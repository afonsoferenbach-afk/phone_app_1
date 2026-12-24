import type { Attachment, Bot, Chat, Message, Quote } from '../../shared/types.ts';
import { ApiError, api, errorText } from './api.ts';
import { randomId } from './device.ts';
import { closeChat, getRoute, navigate } from './router.ts';
import {
  dropOutgoing,
  type Outgoing,
  putBot,
  putChat,
  putMessage,
  saveOutgoing,
  setThread,
  useApp,
  withoutDeleted,
} from './state.ts';
import { addNewer, addOlder, replaceWith, type Thread } from './threads.ts';
import { toast } from './overlays.ts';

const { getState: get, setState: set } = useApp;

// ---- Loading messages --------------------------------------------------------------------------

/** Requests that are under way, so that scrolling doesn't start the same one twice. */
const loading = new Map<string, Promise<void>>();

async function page(chatId: string, query: string): Promise<Thread> {
  const result = await api<Thread>('GET', `/chats/${chatId}/messages${query}`);
  return { ...result, messages: withoutDeleted(result.messages) };
}

/** Runs one load at a time for each chat and direction. */
function load(key: string, chatId: string, work: () => Promise<void>): Promise<void> {
  const running = loading.get(key);
  if (running) return running;
  const promise = work()
    .then(() => {
      if (!get().threadErrors[chatId]) return;
      const { [chatId]: _gone, ...threadErrors } = get().threadErrors;
      set({ threadErrors });
    })
    .catch((error: unknown) => {
      // An open conversation stays useful. Only an empty screen needs an explanation.
      if (!get().threads[chatId]) set({ threadErrors: { ...get().threadErrors, [chatId]: errorText(error) } });
    })
    .finally(() => loading.delete(key));
  loading.set(key, promise);
  return promise;
}

/** Loads the newest messages. */
export function openThread(chatId: string): Promise<void> {
  return load(`latest ${chatId}`, chatId, async () => {
    const before = get().threads[chatId];
    const latest = await page(chatId, '');
    setThread(chatId, (now) => (now?.hasNewer ? latest : replaceWith(before, now, latest)));
  });
}

export function loadOlder(chatId: string): Promise<void> {
  return load(`older ${chatId}`, chatId, async () => {
    const first = get().threads[chatId]?.messages[0];
    if (!first) return;
    const older = await page(chatId, `?before=${first.seq}`);
    setThread(chatId, (thread) => (thread?.messages[0]?.id === first.id ? addOlder(thread, older) : thread));
  });
}

export function loadNewer(chatId: string): Promise<void> {
  return load(`newer ${chatId}`, chatId, async () => {
    const last = get().threads[chatId]?.messages.at(-1);
    if (!last) return;
    const newer = await page(chatId, `?after=${last.seq}`);
    setThread(chatId, (thread) => (thread?.messages.at(-1)?.id === last.id ? addNewer(thread, newer) : thread));
  });
}

/** Loads the part of a chat around one message. */
export async function loadAround(chatId: string, messageId: string): Promise<void> {
  const around = await page(chatId, `?around=${messageId}`);
  setThread(chatId, () => around);
}

/** Loads everything on the screen again, because changes may have been missed. */
export async function refreshThread(chatId: string): Promise<void> {
  const thread = get().threads[chatId];
  const first = thread?.messages[0];
  if (!thread || !first) return openThread(chatId);
  await load(`refresh ${chatId}`, chatId, async () => {
    // Someone who scrolled up far gets the same stretch again, but not without end.
    let fresh = await page(chatId, `?after=${first.seq - 1}`);
    for (let i = 0; fresh.hasNewer && !thread.hasNewer; i++) {
      if (i === 5) {
        fresh = await page(chatId, '');
        break;
      }
      fresh = addNewer(fresh, await page(chatId, `?after=${fresh.messages.at(-1)?.seq ?? first.seq}`));
    }
    if (!fresh.messages.length) fresh = await page(chatId, '');
    else if (fresh.messages[0]!.id === first.id) fresh.hasOlder = thread.hasOlder;
    setThread(chatId, (now) => replaceWith(thread, now, fresh));
  });
}

/** Keeps memory use low: a chat you leave only keeps its newest messages. */
export function trimThread(chatId: string): void {
  setThread(chatId, (thread) => {
    if (!thread || thread.hasNewer) return undefined;
    if (thread.messages.length <= 80) return thread;
    return { ...thread, messages: thread.messages.slice(-60), hasOlder: true };
  });
}

// ---- Sending -----------------------------------------------------------------------------------

export interface NewMessage {
  text: string;
  attachments?: Attachment[];
  quote?: Quote | null;
  forwardedFrom?: string | null;
}

export function sendMessage(chatId: string, input: NewMessage): void {
  saveOutgoing({
    clientId: randomId(),
    chatId,
    text: input.text,
    attachments: input.attachments ?? [],
    quote: input.quote ?? null,
    forwardedFrom: input.forwardedFrom ?? null,
    createdAt: Date.now(),
    error: null,
  });
  void flushOutbox();
}

const sending = new Set<string>();
let sendAgain: ReturnType<typeof setTimeout> | undefined;

/** Sends what is waiting: in order within a chat, and chats next to each other. */
export async function flushOutbox(): Promise<void> {
  clearTimeout(sendAgain);
  const chats = new Set(get().outbox.filter((item) => !item.error).map((item) => item.chatId));
  await Promise.all([...chats].map(flushChat));
}

async function flushChat(chatId: string): Promise<void> {
  if (sending.has(chatId)) return;
  sending.add(chatId);
  try {
    for (;;) {
      const item = get().outbox.find((other) => other.chatId === chatId && !other.error);
      if (!item || !(await deliver(item))) return;
    }
  } finally {
    sending.delete(chatId);
  }
}

/** Returns false when it makes sense to wait and try again later. */
async function deliver(item: Outgoing): Promise<boolean> {
  try {
    const message = await api<Message>('POST', `/chats/${item.chatId}/messages`, {
      clientId: item.clientId,
      text: item.text,
      attachmentIds: item.attachments.map((file) => file.id),
      replyTo: item.quote?.messageId ?? null,
      forwardedFrom: item.forwardedFrom,
    });
    putMessage(message);
    // The chat may not be loaded on this screen, and then nothing else clears it.
    dropOutgoing(item.clientId);
    return true;
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 0 || status === 401 || status === 408 || status >= 500) {
      sendAgain = setTimeout(() => void flushOutbox(), 5000);
      return false;
    }
    // Deleted on another device while this one was offline.
    if (status === 404 && !get().chats[item.chatId]) dropOutgoing(item.clientId);
    else if (get().outbox.some((other) => other.clientId === item.clientId)) saveOutgoing({ ...item, error: errorText(error) });
    return true;
  }
}

export function resend(item: Outgoing): void {
  saveOutgoing({ ...item, error: null });
  void flushOutbox();
}

// ---- Everything else you can do ----------------------------------------------------------------

/** Runs something and shows a short message when it doesn't work. */
export async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    toast(errorText(error));
    return undefined;
  }
}

export async function patchChat(chatId: string, patch: Record<string, unknown>): Promise<boolean> {
  const chat = await attempt(() => api<Chat>('PATCH', `/chats/${chatId}`, patch));
  if (chat) putChat(chat);
  return chat !== undefined;
}

export async function patchMessage(id: string, patch: Record<string, unknown>): Promise<boolean> {
  const message = await attempt(() => api<Message>('PATCH', `/messages/${id}`, patch));
  if (message) putMessage(message);
  return message !== undefined;
}

export const retryMessage = (id: string): Promise<unknown> => attempt(() => api('POST', `/messages/${id}/retry`));
export const stopChat = (chatId: string): Promise<unknown> => attempt(() => api('POST', `/chats/${chatId}/stop`));

export async function deleteChat(chatId: string): Promise<void> {
  if ((await attempt(() => api('DELETE', `/chats/${chatId}`))) && getRoute().chat === chatId) closeChat();
}

/** Opens the one-to-one chat with a contact, and creates it if it was deleted. */
export async function openChatWith(botId: string): Promise<void> {
  const known = Object.values(get().chats).find((chat) => chat.kind === 'direct' && chat.botIds[0] === botId);
  const chat = known ?? (await attempt(() => api<Chat>('POST', `/bots/${botId}/chat`)));
  if (!chat) return;
  putChat(chat);
  navigate({ chat: chat.id, panel: null, side: null });
}

export async function createBot(input: Partial<Bot> & Pick<Bot, 'name' | 'providerId' | 'model'>): Promise<Chat | undefined> {
  const created = await attempt(() => api<{ bot: Bot; chat: Chat }>('POST', '/bots', input));
  if (!created) return undefined;
  putBot(created.bot);
  putChat(created.chat);
  return created.chat;
}

/** A message to scroll to. The chat screen picks this up. */
export interface Target {
  chatId: string;
  messageId: string;
}

let target: Target | null = null;
const targetListeners = new Set<() => void>();

export function jumpTo(chatId: string, messageId: string, route: { panel?: string | null; side?: string | null } = {}): void {
  target = { chatId, messageId };
  navigate({ chat: chatId, ...route });
  for (const listener of targetListeners) listener();
}

export function takeTarget(chatId: string): string | null {
  if (target?.chatId !== chatId) return null;
  const { messageId } = target;
  target = null;
  return messageId;
}

export function onTarget(listener: () => void): () => void {
  targetListeners.add(listener);
  return () => targetListeners.delete(listener);
}
