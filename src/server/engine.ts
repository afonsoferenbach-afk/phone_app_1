import { mentionedTargets } from '../shared/mentions.ts';
import { plainPreview } from '../shared/text.ts';
import type { Attachment, Bot, Chat, Message, MessageError, MessageMeta, ServerEvent } from '../shared/types.ts';
import { buildContext } from './context.ts';
import { newId } from './crypto.ts';
import { UserError } from './errors.ts';
import { isAttachmentError, ProviderError } from './providers/errors.ts';
import { adapterFor } from './providers/index.ts';
import type { FinishReason, StreamEvent, Usage } from './providers/types.ts';
import type { Services } from './services.ts';
import type { Store } from './store.ts';

/** How often growing replies are sent to devices, and how often they are saved. */
const SEND_EVERY = 45;
const SAVE_EVERY = 1000;
/** Replies that bots may trigger by mentioning each other, for each message of yours. */
const MAX_HANDOVERS = 5;

type CancelReason = 'superseded' | 'stopped' | 'deleted' | 'shutdown';

/** One reply being written. */
interface Job {
  message: Message;
  bot: Bot;
  controller: AbortController;
  cancelled: CancelReason | null;
  /** Rewrites an earlier reply, so new messages don't restart it. */
  rewrite: boolean;
  startedAt: number;
  sentText: number;
  sentThinking: number;
  sendTimer: NodeJS.Timeout | null;
  savedAt: number;
}

/** What is going on in one chat. */
interface Room {
  chatId: string;
  jobs: Map<string, Job>;
  /** Bots that still have to answer, in order. */
  queue: string[];
  handovers: number;
}

export interface SendInput {
  clientId: string;
  text: string;
  attachments: Attachment[];
  replyTo: string | null;
  forwardedFrom?: string | null;
}

/**
 * Runs the conversations. Replies are written here, on the server, so they carry on when
 * a phone locks its screen, and every device sees the same thing.
 */
export class Engine {
  readonly #store: Store;
  readonly #services: Services;
  readonly #rooms = new Map<string, Room>();
  #stopping = false;

  constructor(store: Store, services: Services) {
    this.#store = store;
    this.#services = services;
  }

  // ---- What you can do ----------------------------------------------------------------------

  send(chat: Chat, input: SendInput): Message {
    const existing = this.#store.messageByClientId(input.clientId);
    if (existing) {
      // The phone lost the first answer and sent it again.
      if (existing.chatId === chat.id) return existing;
      throw new UserError(409, 'This message was already sent in another chat.');
    }
    const quoted = input.replyTo ? this.#store.getMessage(input.replyTo) : null;
    const { settings } = this.#store;
    const message = this.#store.insertMessage({
      id: newId(),
      chatId: chat.id,
      clientId: input.clientId,
      role: 'user',
      botId: null,
      authorName: settings.profileName || 'User',
      text: input.text,
      thinking: '',
      attachments: input.attachments,
      quote:
        quoted && quoted.chatId === chat.id && quoted.role !== 'event'
          ? {
              messageId: quoted.id,
              authorName: quoted.role === 'user' ? settings.profileName || 'User' : quoted.authorName,
              botId: quoted.botId,
              text: plainPreview(quoted.text, 600),
              attachment: quoted.attachments[0] ?? null,
            }
          : null,
      status: 'sent',
      error: null,
      meta: input.forwardedFrom ? { forwardedFrom: input.forwardedFrom } : {},
      starred: false,
      reaction: null,
      forwarded: input.forwardedFrom !== undefined && input.forwardedFrom !== null,
      edited: false,
      event: null,
      createdAt: Date.now(),
    });
    this.#store.refreshChat(chat.id, { readSeq: message.seq, markedUnread: false });
    this.#ask(chat, this.#responders(chat, message));
    return message;
  }

  /** Writes a reply again, in the same place. */
  retry(messageId: string): void {
    const message = this.#store.getMessage(messageId);
    if (!message || message.role !== 'bot') throw new UserError(404, 'That message is gone.');
    const room = this.#room(message.chatId);
    if (room.jobs.size) throw new UserError(409, 'Wait until the current reply is finished.');
    const bot = message.botId ? this.#store.bots.get(message.botId) : undefined;
    if (!bot) throw new UserError(409, `${message.authorName} is no longer in your contacts.`);
    const newest = this.#store.lastUserMessage(message.chatId);
    Object.assign(message, {
      text: '',
      thinking: '',
      status: 'pending',
      error: null,
      meta: {},
      reaction: null,
      authorName: bot.name,
    } satisfies Partial<Message>);
    this.#store.saveMessage(message);
    room.handovers = MAX_HANDOVERS;
    this.#start(room, bot, message, Boolean(newest && newest.seq > message.seq));
    this.#store.refreshChat(message.chatId);
  }

  /** Changes your last message and has it answered again. */
  edit(messageId: string, text: string): Message {
    const message = this.#store.getMessage(messageId);
    if (!message || message.role !== 'user') throw new UserError(404, 'That message is gone.');
    const chat = this.#chat(message.chatId);
    if (this.#store.lastUserMessage(chat.id)?.id !== messageId) {
      throw new UserError(409, 'Only your last message can be edited.');
    }
    if (!text.trim() && !message.attachments.length) throw new UserError(400, 'Write something first.');
    const room = this.#room(chat.id);
    room.queue = [];
    const answers = this.#store
      .messagesAfter(chat.id, message.seq, 1000)
      .filter((other) => other.role === 'bot')
      .map((other) => other.id);
    this.#cancel(room, 'deleted');
    this.#store.deleteMessages(chat.id, answers);
    Object.assign(message, { text, edited: true, status: 'sent' } satisfies Partial<Message>);
    this.#store.saveMessage(message);
    this.#store.refreshChat(chat.id, { readSeq: message.seq });
    this.#ask(chat, this.#responders(chat, message));
    return message;
  }

  /** Stops every reply in a chat, and the ones still waiting. */
  stop(chatId: string): void {
    const room = this.#rooms.get(chatId);
    if (!room) return;
    room.queue = [];
    this.#cancel(room, 'stopped');
  }

  deleteMessages(chatId: string, ids: string[]): void {
    const room = this.#rooms.get(chatId);
    for (const id of ids) {
      const job = room?.jobs.get(id);
      if (room && job) this.#cancelJob(room, job, 'deleted');
    }
    this.#store.deleteMessages(chatId, ids);
    this.#store.refreshChat(chatId);
    if (room) this.#continue(room);
  }

  clearChat(chatId: string, keepStarred: boolean): void {
    this.#abandon(chatId);
    this.#store.clearChat(chatId, keepStarred);
  }

  deleteChat(chatId: string): void {
    this.#abandon(chatId);
    this.#rooms.delete(chatId);
    this.#store.deleteChat(chatId);
  }

  /** Takes a bot out of a chat that is going on. */
  removeBot(chatId: string, botId: string): void {
    const room = this.#rooms.get(chatId);
    if (!room) return;
    room.queue = room.queue.filter((id) => id !== botId);
    for (const job of [...room.jobs.values()]) if (job.bot.id === botId) this.#cancelJob(room, job, 'stopped');
    this.#continue(room);
  }

  /** Replies that were being written when the server stopped. */
  recover(): void {
    const chats = new Set<string>();
    for (const message of this.#store.unfinishedMessages()) {
      message.status = 'interrupted';
      message.text = message.text.trimEnd();
      this.#store.saveMessage(message);
      chats.add(message.chatId);
    }
    for (const id of chats) this.#store.refreshChat(id);
  }

  shutdown(): void {
    this.#stopping = true;
    for (const room of this.#rooms.values()) {
      room.queue = [];
      this.#cancel(room, 'shutdown');
    }
  }

  // ---- Whose turn it is ---------------------------------------------------------------------

  #room(chatId: string): Room {
    let room = this.#rooms.get(chatId);
    if (!room) {
      room = { chatId, jobs: new Map(), queue: [], handovers: 0 };
      this.#rooms.set(chatId, room);
    }
    return room;
  }

  #chat(chatId: string): Chat {
    const chat = this.#store.chats.get(chatId);
    if (!chat) throw new UserError(404, 'That chat is gone.');
    return chat;
  }

  /** Mentioned bots answer. Without a mention it is the bot you reply to, or whoever the group allows. */
  #responders(chat: Chat, message: Message): string[] {
    if (chat.kind === 'direct') return chat.botIds;
    const bots = this.#members(chat);
    const mentioned = mentionedTargets(message.text, bots);
    if (mentioned.length) return mentioned.map((bot) => bot.id);
    if (message.quote?.botId && chat.botIds.includes(message.quote.botId)) return [message.quote.botId];
    return chat.respond === 'everyone' ? chat.botIds : [];
  }

  #members(chat: Chat): Bot[] {
    return chat.botIds.map((id) => this.#store.bots.get(id)).filter((bot) => bot !== undefined);
  }

  #ask(chat: Chat, botIds: string[]): void {
    const room = this.#room(chat.id);
    // A bot that hasn't said anything yet starts over, so that it answers both messages at once.
    const restarted: string[] = [];
    for (const job of [...room.jobs.values()]) {
      if (job.message.status !== 'pending' || job.rewrite) continue;
      restarted.push(job.bot.id);
      this.#cancelJob(room, job, 'superseded');
    }
    room.queue = [...new Set([...restarted, ...room.queue, ...botIds])];
    room.handovers = 0;
    this.#continue(room);
  }

  /** Starts whoever is next, once nobody is writing. */
  #continue(room: Room): void {
    if (this.#stopping || room.jobs.size) return;
    const chat = this.#store.chats.get(room.chatId);
    if (!chat) return;
    while (room.queue.length) {
      const id = room.queue.shift()!;
      const bot = this.#store.bots.get(id);
      if (!bot || !chat.botIds.includes(id)) continue;
      const message = this.#store.insertMessage({
        id: newId(),
        chatId: room.chatId,
        clientId: null,
        role: 'bot',
        botId: bot.id,
        authorName: bot.name,
        text: '',
        thinking: '',
        attachments: [],
        quote: null,
        status: 'pending',
        error: null,
        meta: {},
        starred: false,
        reaction: null,
        forwarded: false,
        edited: false,
        event: null,
        createdAt: Date.now(),
      });
      this.#start(room, bot, message, false);
      if (chat.kind === 'direct' || chat.turns === 'one-by-one') return;
    }
  }

  #start(room: Room, bot: Bot, message: Message, rewrite: boolean): void {
    const job: Job = {
      message,
      bot,
      controller: new AbortController(),
      cancelled: null,
      rewrite,
      startedAt: Date.now(),
      sentText: 0,
      sentThinking: 0,
      sendTimer: null,
      savedAt: Date.now(),
    };
    this.#store.live.set(message.id, message);
    room.jobs.set(message.id, job);
    this.#updateTyping(room);
    void this.#run(room, job);
  }

  #updateTyping(room: Room): void {
    this.#store.setTyping(
      room.chatId,
      [...room.jobs.values()].map((job) => job.bot.id),
    );
  }

  // ---- Stopping -----------------------------------------------------------------------------

  #abandon(chatId: string): void {
    const room = this.#rooms.get(chatId);
    if (!room) return;
    room.queue = [];
    this.#cancel(room, 'deleted');
  }

  #cancel(room: Room, reason: CancelReason): void {
    for (const job of [...room.jobs.values()]) this.#cancelJob(room, job, reason);
  }

  /** Everything here happens at once, so nothing the service still sends can sneak in afterwards. */
  #cancelJob(room: Room, job: Job, reason: CancelReason): void {
    if (job.cancelled) return;
    job.cancelled = reason;
    job.controller.abort(new Error(reason));
    this.#release(room, job);
    const { message } = job;
    if (reason === 'deleted') return;
    if (reason === 'shutdown') {
      message.status = 'interrupted';
      this.#store.writeMessage(message);
      return;
    }
    if (message.text.trim()) {
      message.text = message.text.trimEnd();
      message.status = 'stopped';
      message.meta.totalMs = Date.now() - job.startedAt;
      this.#store.saveMessage(message);
    } else {
      this.#store.deleteMessages(room.chatId, [message.id]);
    }
    this.#store.refreshChat(room.chatId);
  }

  #release(room: Room, job: Job): void {
    if (job.sendTimer) clearTimeout(job.sendTimer);
    job.sendTimer = null;
    this.#store.live.delete(job.message.id);
    room.jobs.delete(job.message.id);
    this.#updateTyping(room);
  }

  // ---- Writing a reply ----------------------------------------------------------------------

  async #run(room: Room, job: Job): Promise<void> {
    let error: MessageError | null = null;
    let finish: Extract<StreamEvent, { type: 'finish' }> | null = null;
    try {
      finish = await this.#generate(room, job);
    } catch (caught) {
      if (job.cancelled) return;
      error = toMessageError(caught);
      if (!(caught instanceof ProviderError)) console.error('Unexpected problem while writing a reply:', caught);
    }
    if (job.cancelled) return;

    const { message } = job;
    message.text = message.text.trimEnd().toWellFormed();
    message.thinking = message.thinking.trim().toWellFormed();
    message.meta.totalMs = Date.now() - job.startedAt;
    if (finish) error = this.#applyFinish(job, finish);
    message.error = error;
    message.status = error ? 'error' : 'done';
    this.#release(room, job);
    this.#store.saveMessage(message);
    this.#store.refreshChat(room.chatId);
    if (!error) this.#handOver(room, job);
    this.#continue(room);
  }

  /** Puts the ending into words. Returns an error when there is nothing worth keeping. */
  #applyFinish(job: Job, finish: Extract<StreamEvent, { type: 'finish' }>): MessageError | null {
    const { message, bot } = job;
    applyUsage(message.meta, finish.usage);
    if (finish.answeredBy) {
      message.meta.answeredBy = finish.answeredBy;
      message.meta.notice = `${message.meta.modelName ?? 'The chosen model'} declined, so ${finish.answeredBy} answered instead.`;
    }
    const detail = finish.detail ?? null;
    const endings: Record<FinishReason, () => MessageError | null> = {
      stop: () => null,
      refusal: () => {
        // What came before a refusal isn't meant to be read as an answer.
        message.text = '';
        return { code: 'refusal', message: `${bot.name} declined to answer this.`, detail };
      },
      filtered: () => ({
        code: 'filtered',
        message: message.text
          ? 'The service’s content filter cut this reply off.'
          : 'The service’s content filter blocked this message.',
        detail,
      }),
      length: () => {
        if (!message.text) {
          return {
            code: 'empty',
            message: 'The model reached its length limit before it could answer. Try again, or ask for something shorter.',
            detail,
          };
        }
        message.meta.notice = 'This reply was cut off at the model’s length limit. Say “continue” to get the rest.';
        return null;
      },
      context: () => {
        const text = 'This chat has become longer than the model can read. Start a new topic, or clear the chat.';
        if (!message.text) return { code: 'context_length', message: text, detail };
        message.meta.notice = text;
        return null;
      },
    };
    const error = endings[finish.reason]();
    if (error || message.text) return error;
    return { code: 'empty', message: `${bot.name} sent an empty reply. Try again.`, detail };
  }

  /** Lets a bot bring in another one with "@Name", when the group allows it. */
  #handOver(room: Room, job: Job): void {
    const chat = this.#store.chats.get(room.chatId);
    if (chat?.kind !== 'group' || !chat.botsCanMention) return;
    const others = this.#members(chat).filter((bot) => bot.id !== job.bot.id);
    for (const bot of mentionedTargets(job.message.text, others)) {
      if (room.handovers >= MAX_HANDOVERS) return;
      if (room.queue.includes(bot.id) || [...room.jobs.values()].some((other) => other.bot.id === bot.id)) continue;
      room.queue.push(bot.id);
      room.handovers++;
    }
  }

  async #generate(room: Room, job: Job): Promise<Extract<StreamEvent, { type: 'finish' }>> {
    const { bot, message, controller } = job;
    const { signal } = controller;
    const provider = bot.providerId ? this.#store.providers.get(bot.providerId) : undefined;
    if (!provider) {
      throw new ProviderError('no_provider', `${bot.name} has no AI service. Choose one on the contact’s page.`);
    }
    if (!bot.model) {
      throw new ProviderError('no_model', `${bot.name} has no model. Choose one on the contact’s page.`);
    }
    const connection = this.#services.connection(provider);
    const info = await this.#services.info(provider, bot.model, bot.modelInfo);
    signal.throwIfAborted();
    message.meta.model = bot.model;
    message.meta.modelName = info?.name ?? bot.modelInfo?.name ?? bot.model;
    message.meta.providerName = provider.name;

    let squeeze = 0;
    let attachments: 'native' | 'text' = 'native';
    let tries = 0;
    for (;;) {
      const chat = this.#chat(room.chatId);
      const context = await buildContext(this.#store, { chat, bot, info, beforeSeq: message.seq, squeeze, attachments });
      signal.throwIfAborted();
      try {
        const events = adapterFor(provider.kind).stream(connection, {
          model: bot.model,
          info,
          system: context.system,
          turns: context.turns,
          effort: bot.effort,
          showThinking: bot.showThinking,
          temperature: bot.temperature,
          contextLimit: bot.contextLimit,
          signal,
        });
        for await (const event of events) {
          signal.throwIfAborted();
          if (event.type === 'finish') {
            this.#services.setStatus(provider.id, null);
            if (attachments === 'text') {
              message.meta.notice = 'The model couldn’t open the attached file, so it only saw the text.';
            } else if (context.unseenPicture) {
              message.meta.notice = 'This model can’t see pictures, so it only read the text.';
            }
            return event;
          }
          this.#take(room, job, event);
        }
        throw new ProviderError('server', `${provider.name} ended the reply too early. Try again.`);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ProviderError)) throw error;
        if (error.code === 'network' || error.code === 'auth') this.#services.setStatus(provider.id, error);
        const nothingYet = !message.text && !message.thinking;
        if (nothingYet && attachments === 'native' && context.hasNativeAttachments && isAttachmentError(error)) {
          attachments = 'text';
          continue;
        }
        if (nothingYet && error.code === 'context_length') {
          if (context.canSqueeze && squeeze < 5) {
            squeeze++;
            continue;
          }
          throw new ProviderError('context_length', 'Your message, with its files, is longer than this model can read.', {
            detail: error.detail,
            status: error.status,
          });
        }
        const wait = nothingYet ? retryDelay(error, tries, provider.kind === 'anthropic', connection.local) : null;
        if (wait === null) throw error;
        tries++;
        await sleep(wait, signal);
      }
    }
  }

  #take(room: Room, job: Job, event: Exclude<StreamEvent, { type: 'finish' }>): void {
    const { message, bot } = job;
    switch (event.type) {
      case 'accepted':
        this.#tick(room, message, 'delivered');
        return;
      case 'thinking':
        if (!bot.showThinking) return;
        message.thinking = message.thinking ? message.thinking + event.text : event.text.trimStart();
        break;
      case 'text-was-thinking':
        if (bot.showThinking) message.thinking += message.text;
        message.text = '';
        message.status = 'pending';
        delete message.meta.firstTokenMs;
        job.sentText = 0;
        job.sentThinking = message.thinking.length;
        this.#store.saveMessage(message);
        return;
      case 'text': {
        const text = message.text ? event.text : event.text.trimStart();
        if (!text) return;
        const first = !message.text;
        message.text += text;
        if (first) {
          const now = Date.now();
          message.status = 'streaming';
          message.createdAt = now;
          message.meta.firstTokenMs = now - job.startedAt;
          job.sentText = message.text.length;
          job.sentThinking = message.thinking.length;
          job.savedAt = now;
          this.#store.saveMessage(message);
          this.#tick(room, message, 'read');
          return;
        }
        break;
      }
    }
    job.sendTimer ??= setTimeout(() => this.#sendGrowth(job), SEND_EVERY);
  }

  /** Sends only what was added since last time. */
  #sendGrowth(job: Job): void {
    job.sendTimer = null;
    const { message } = job;
    message.rev = this.#store.nextRev();
    this.#store.onEvent({
      type: 'delta',
      chatId: message.chatId,
      messageId: message.id,
      rev: message.rev,
      textAt: job.sentText,
      text: message.text.slice(job.sentText),
      thinkingAt: job.sentThinking,
      thinking: message.thinking.slice(job.sentThinking),
    } satisfies ServerEvent);
    job.sentText = message.text.length;
    job.sentThinking = message.thinking.length;
    if (Date.now() - job.savedAt > SAVE_EVERY) {
      job.savedAt = Date.now();
      this.#store.writeMessage(message);
    }
  }

  #tick(room: Room, reply: Message, to: 'delivered' | 'read'): void {
    for (const message of this.#store.messagesToTick(room.chatId, reply.seq, to)) {
      message.status = to;
      this.#store.saveMessage(message);
    }
    const chat = this.#store.chats.get(room.chatId);
    if (chat?.lastMessage?.role === 'user') this.#store.refreshChat(room.chatId);
  }
}

function applyUsage(meta: MessageMeta, usage: Usage): void {
  if (usage.inputTokens !== undefined) meta.inputTokens = usage.inputTokens;
  if (usage.outputTokens !== undefined) meta.outputTokens = usage.outputTokens;
}

function toMessageError(error: unknown): MessageError {
  if (error instanceof ProviderError) return { code: error.code, message: error.message, detail: error.detail };
  return { code: 'server', message: 'Something went wrong while writing this reply. Try again.', detail: null };
}

/** How long to wait before trying again by itself, or `null` to give up and say what happened. */
function retryDelay(error: ProviderError, tries: number, sdkRetries: boolean, local: boolean): number | null {
  // The Claude SDK has already tried several times.
  if (sdkRetries || tries >= 2) return null;
  switch (error.code) {
    case 'rate_limit':
      if (error.retryAfterMs !== null) return error.retryAfterMs <= 20_000 ? error.retryAfterMs + 250 : null;
      return tries === 0 ? 2500 : null;
    case 'overloaded':
    case 'server':
      return error.status === null ? null : 1000 * 3 ** tries;
    case 'network':
      return local || tries > 0 ? null : 1000;
    default:
      return null;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
