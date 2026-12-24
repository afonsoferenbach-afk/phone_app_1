import { create } from 'zustand';
import type {
  Attachment,
  Bot,
  Chat,
  Message,
  Provider,
  PullProgress,
  Quote,
  ServerEvent,
  Settings,
} from '../../shared/types.ts';
import { readJson, writeJson } from './preferences.ts';
import { addPiece, removeMessages, type Thread, upsert } from './threads.ts';

/** A message of yours that the server hasn't confirmed yet. */
export interface Outgoing {
  clientId: string;
  chatId: string;
  text: string;
  attachments: Attachment[];
  quote: Quote | null;
  forwardedFrom: string | null;
  createdAt: number;
  /** Set when the server refused it. */
  error: string | null;
}

export interface AppState {
  phase: 'loading' | 'setup' | 'login' | 'ready';
  /** Setup needs the code that is shown where the app runs. */
  needsCode: boolean;
  /** `blocked`: the app answers, but something in between doesn't let live updates through. */
  link: 'connecting' | 'online' | 'offline' | 'blocked';
  settings: Settings;
  providers: Record<string, Provider>;
  bots: Record<string, Bot>;
  chats: Record<string, Chat>;
  pulls: Record<string, PullProgress>;
  threads: Record<string, Thread>;
  /** Why the messages of a chat could not be loaded. */
  threadErrors: Record<string, string>;
  outbox: Outgoing[];
  drafts: Record<string, string>;
  build: string | null;
  /** The website was updated while this page was open. */
  outdated: boolean;
}

const OUT = 'parley-out-';
const DRAFTS = 'parley-drafts';

function loadOutbox(): Outgoing[] {
  const found: Outgoing[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(OUT)) continue;
      const item = readJson<Outgoing | null>(key, null);
      if (item) found.push(item);
    }
  } catch {
    // No storage in this browser.
  }
  return found.sort((a, b) => a.createdAt - b.createdAt);
}

export const EMPTY_SETTINGS: Settings = {
  profileName: '',
  profileAbout: '',
  profileAvatar: { text: '', color: 0, fileId: null },
  timeZone: '',
  rev: 0,
};

export const useApp = create<AppState>(() => ({
  phase: 'loading',
  needsCode: false,
  link: 'connecting',
  settings: EMPTY_SETTINGS,
  providers: {},
  bots: {},
  chats: {},
  pulls: {},
  threads: {},
  threadErrors: {},
  outbox: loadOutbox(),
  drafts: readJson<Record<string, string>>(DRAFTS, {}),
  build: null,
  outdated: false,
}));

const { getState: get, setState: set } = useApp;

/** Things deleted while this page is open. A slow answer from before must not bring them back. */
const gone = new Set<string>();

export const withoutDeleted = (messages: Message[]): Message[] => messages.filter((message) => !gone.has(message.id));

type Kind = 'providers' | 'bots' | 'chats';

function put<T extends { id: string; rev: number }>(kind: Kind, item: T): void {
  if (gone.has(item.id)) return;
  const items = get()[kind] as unknown as Record<string, T>;
  if ((items[item.id]?.rev ?? -1) >= item.rev) return;
  set({ [kind]: { ...items, [item.id]: item } } as unknown as Partial<AppState>);
}

function drop(kind: Kind | 'threads', id: string): void {
  gone.add(id);
  const { [id]: _gone, ...rest } = get()[kind] as Record<string, unknown>;
  set({ [kind]: rest } as unknown as Partial<AppState>);
}

export const putBot = (bot: Bot): void => put('bots', bot);
export const putChat = (chat: Chat): void => put('chats', chat);
export const putProvider = (provider: Provider): void => put('providers', provider);

export function putSettings(settings: Settings): void {
  if (settings.rev > get().settings.rev) set({ settings });
}

export function putPull(pull: PullProgress): void {
  set({ pulls: { ...get().pulls, [pull.id]: pull } });
}

export function setThread(chatId: string, change: (thread: Thread | undefined) => Thread | undefined): void {
  const { threads } = get();
  const next = change(threads[chatId]);
  if (next === threads[chatId]) return;
  if (next) set({ threads: { ...threads, [chatId]: next } });
  else {
    const { [chatId]: _gone, ...rest } = threads;
    set({ threads: rest });
  }
}

export function putMessage(message: Message): void {
  if (gone.has(message.id)) return;
  const { threads, outbox } = get();
  const thread = threads[message.chatId];
  const patch: Partial<AppState> = {};
  if (thread) {
    const next = upsert(thread, message);
    if (next !== thread) patch.threads = { ...threads, [message.chatId]: next };
  }
  // The message and its waiting copy change places in one step, so the bubble doesn't flicker.
  if (message.clientId && outbox.some((item) => item.clientId === message.clientId)) {
    patch.outbox = outbox.filter((item) => item.clientId !== message.clientId);
    forget(message.clientId);
  }
  if (Object.keys(patch).length) set(patch);
}

export function setDraft(chatId: string, text: string): void {
  const { [chatId]: _old, ...rest } = get().drafts;
  const drafts = text ? { ...rest, [chatId]: text } : rest;
  set({ drafts });
  writeJson(DRAFTS, drafts);
}

// ---- Messages on their way -------------------------------------------------------------------

function forget(clientId: string): void {
  try {
    localStorage.removeItem(OUT + clientId);
  } catch {
    // Nothing was stored then either.
  }
}

/** Every waiting message has its own entry, so two open tabs don't overwrite each other's. */
export function saveOutgoing(item: Outgoing): void {
  writeJson(OUT + item.clientId, item);
  const { outbox } = get();
  const known = outbox.some((other) => other.clientId === item.clientId);
  set({ outbox: known ? outbox.map((other) => (other.clientId === item.clientId ? item : other)) : [...outbox, item] });
}

export function dropOutgoing(clientId: string): void {
  forget(clientId);
  set({ outbox: get().outbox.filter((item) => item.clientId !== clientId) });
}

// ---- What the server tells us ----------------------------------------------------------------

const byId = <T extends { id: string }>(items: T[]): Record<string, T> =>
  Object.fromEntries(items.map((item) => [item.id, item]));

/** Applies one live event. Returns the id of a message that has to be fetched again, if any. */
export function applyEvent(event: ServerEvent): string | null {
  switch (event.type) {
    case 'hello': {
      const { snapshot } = event;
      const { build } = get();
      set({
        phase: 'ready',
        link: 'online',
        settings: snapshot.settings,
        providers: byId(snapshot.providers),
        bots: byId(snapshot.bots),
        chats: byId(snapshot.chats),
        pulls: byId(snapshot.pulls),
        build: build ?? snapshot.build,
        outdated: build !== null && build !== snapshot.build,
      });
      return null;
    }
    case 'settings':
      putSettings(event.settings);
      return null;
    case 'provider':
      putProvider(event.provider);
      return null;
    case 'provider-deleted':
      drop('providers', event.id);
      return null;
    case 'bot':
      putBot(event.bot);
      return null;
    case 'bot-deleted':
      drop('bots', event.id);
      return null;
    case 'chat':
      putChat(event.chat);
      return null;
    case 'chat-deleted':
      drop('chats', event.id);
      drop('threads', event.id);
      for (const item of get().outbox) if (item.chatId === event.id) dropOutgoing(item.clientId);
      if (get().drafts[event.id]) setDraft(event.id, '');
      return null;
    case 'message':
      putMessage(event.message);
      return null;
    case 'delta': {
      const thread = get().threads[event.chatId];
      const next = thread && addPiece(thread, event);
      if (next === null) return event.messageId;
      if (next && next !== thread) set({ threads: { ...get().threads, [event.chatId]: next } });
      return null;
    }
    case 'messages-deleted':
      for (const id of event.ids) gone.add(id);
      setThread(event.chatId, (thread) => thread && removeMessages(thread, event.ids));
      return null;
    case 'chat-cleared': {
      const kept = new Set(event.keptIds);
      setThread(event.chatId, (thread) => {
        if (!thread) return thread;
        const removed = thread.messages.filter((message) => !kept.has(message.id)).map((message) => message.id);
        for (const id of removed) gone.add(id);
        return removeMessages(thread, removed);
      });
      return null;
    }
    case 'pull':
      putPull(event.pull);
      return null;
    default:
      return null;
  }
}
