import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type {
  Attachment,
  AttachmentKind,
  Avatar,
  Bot,
  Chat,
  Message,
  MessageError,
  MessageMeta,
  MessageStatus,
  Provider,
  Quote,
  ServerEvent,
  Settings,
} from '../shared/types.ts';
import { foldText, plainPreview } from '../shared/text.ts';
import type { SecretBox } from './crypto.ts';
import { Database, type Row } from './db.ts';

interface MessageData {
  authorName: string;
  attachments: Attachment[];
  quote: Quote | null;
  error: MessageError | null;
  meta: MessageMeta;
  reaction: string | null;
  forwarded: boolean;
  edited: boolean;
}

export type NewMessage = Omit<Message, 'seq' | 'rev'>;

const DEFAULT_AVATAR: Avatar = { text: '', color: 0, fileId: null };

const DEFAULT_SETTINGS: Settings = {
  profileName: '',
  profileAbout: '',
  profileAvatar: DEFAULT_AVATAR,
  timeZone: 'UTC',
  rev: 0,
};

/** States a message can be in only while the server is working on it. */
const UNFINISHED: MessageStatus[] = ['pending', 'streaming'];

/**
 * Keeps everything that has to survive a restart. Services, bots and chats are also held in memory,
 * because they are few and are read all the time. Every change is announced through `onEvent`.
 */
export class Store {
  readonly db: Database;
  readonly filesDir: string;
  readonly settings: Settings;
  readonly providers = new Map<string, Provider>();
  readonly bots = new Map<string, Bot>();
  readonly chats = new Map<string, Chat>();
  /** Replies being written now. Newer than what the database holds. */
  readonly live = new Map<string, Message>();
  onEvent: (event: ServerEvent) => void = () => {};

  readonly #box: SecretBox;
  readonly #sealedKeys = new Map<string, string>();
  #rev = Date.now() * 1000;

  constructor(dataDir: string, box: SecretBox) {
    this.db = new Database(dataDir);
    this.#box = box;
    this.filesDir = join(dataDir, 'files');
    mkdirSync(this.filesDir, { recursive: true, mode: 0o700 });

    this.settings = { ...DEFAULT_SETTINGS, ...(this.getValue<Partial<Settings>>('settings') ?? {}) };
    for (const row of this.db.all('SELECT data, sealed_key FROM providers')) {
      const provider = JSON.parse(String(row['data'])) as Provider;
      this.providers.set(provider.id, provider);
      if (row['sealed_key']) this.#sealedKeys.set(provider.id, String(row['sealed_key']));
    }
    for (const row of this.db.all('SELECT data FROM bots')) {
      const bot = JSON.parse(String(row['data'])) as Bot;
      this.bots.set(bot.id, bot);
    }
    for (const row of this.db.all('SELECT data FROM chats')) {
      const chat = JSON.parse(String(row['data'])) as Chat;
      this.chats.set(chat.id, { ...chat, typing: [] });
    }
  }

  /** Grows with every change, also across restarts, so a device can tell old news from new. */
  nextRev(): number {
    this.#rev = Math.max(this.#rev + 1, Date.now() * 1000);
    return this.#rev;
  }

  close(): void {
    this.db.close();
  }

  // ---- Small values -------------------------------------------------------------------------

  getValue<T>(key: string): T | null {
    const row = this.db.get('SELECT value FROM kv WHERE key = ?', key);
    return row ? (JSON.parse(String(row['value'])) as T) : null;
  }

  setValue(key: string, value: unknown): void {
    this.db.run(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      key,
      JSON.stringify(value),
    );
  }

  saveSettings(patch: Partial<Omit<Settings, 'rev'>>): Settings {
    const next = { ...this.settings, ...patch, rev: this.nextRev() };
    this.setValue('settings', next);
    Object.assign(this.settings, next);
    this.onEvent({ type: 'settings', settings: { ...next } });
    return next;
  }

  // ---- AI services --------------------------------------------------------------------------

  /** `apiKey`: text saves a new key, `null` removes it, `undefined` leaves it alone. */
  saveProvider(provider: Omit<Provider, 'rev'>, apiKey?: string | null): Provider {
    const next: Provider = { ...provider, rev: this.nextRev() };
    let sealed = this.#sealedKeys.get(provider.id) ?? null;
    if (apiKey !== undefined) sealed = apiKey ? this.#box.seal(apiKey) : null;
    if (apiKey !== undefined) {
      next.hasKey = Boolean(apiKey);
      next.keyTail = apiKey ? apiKey.slice(-4) : null;
    }
    this.db.run(
      `INSERT INTO providers (id, data, sealed_key) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET data = excluded.data, sealed_key = excluded.sealed_key`,
      next.id,
      JSON.stringify(next),
      sealed,
    );
    if (sealed) this.#sealedKeys.set(next.id, sealed);
    else this.#sealedKeys.delete(next.id);
    this.providers.set(next.id, next);
    this.onEvent({ type: 'provider', provider: next });
    return next;
  }

  /** The saved key in plain text. `undefined` means there is one, but it can't be read any more. */
  providerKey(id: string): string | null | undefined {
    const sealed = this.#sealedKeys.get(id);
    if (!sealed) return null;
    return this.#box.open(sealed) ?? undefined;
  }

  deleteProvider(id: string): void {
    this.db.run('DELETE FROM providers WHERE id = ?', id);
    this.providers.delete(id);
    this.#sealedKeys.delete(id);
    this.onEvent({ type: 'provider-deleted', id });
  }

  // ---- Bots ---------------------------------------------------------------------------------

  saveBot(bot: Omit<Bot, 'rev'>): Bot {
    const next: Bot = { ...bot, rev: this.nextRev() };
    this.db.run(
      'INSERT INTO bots (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data',
      next.id,
      JSON.stringify(next),
    );
    this.bots.set(next.id, next);
    this.onEvent({ type: 'bot', bot: next });
    return next;
  }

  deleteBot(id: string): void {
    this.db.run('DELETE FROM bots WHERE id = ?', id);
    this.bots.delete(id);
    this.onEvent({ type: 'bot-deleted', id });
  }

  directChat(botId: string): Chat | undefined {
    for (const chat of this.chats.values()) {
      if (chat.kind === 'direct' && chat.botIds[0] === botId) return chat;
    }
    return undefined;
  }

  // ---- Chats --------------------------------------------------------------------------------

  saveChat(chat: Omit<Chat, 'rev'>): Chat {
    const next: Chat = { ...chat, rev: this.nextRev() };
    const { typing: _typing, ...stored } = next;
    this.db.run(
      'INSERT INTO chats (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data',
      next.id,
      JSON.stringify(stored),
    );
    this.chats.set(next.id, next);
    this.onEvent({ type: 'chat', chat: next });
    return next;
  }

  /** Who is writing changes often and means nothing after a restart, so it is never saved. */
  setTyping(chatId: string, botIds: string[]): void {
    const chat = this.chats.get(chatId);
    if (!chat) return;
    if (chat.typing.length === botIds.length && chat.typing.every((id, i) => id === botIds[i])) return;
    const next = { ...chat, typing: botIds, rev: this.nextRev() };
    this.chats.set(chatId, next);
    this.onEvent({ type: 'chat', chat: next });
  }

  /** Recounts unread messages and picks the line shown in the chat list. */
  refreshChat(chatId: string, patch: Partial<Chat> = {}): Chat | null {
    const current = this.chats.get(chatId);
    if (!current) return null;
    const chat = { ...current, ...patch };
    const last = this.db.get(
      `SELECT * FROM messages WHERE chat_id = ? AND role != 'event' AND status != 'pending' ORDER BY seq DESC LIMIT 1`,
      chatId,
    );
    const unread = this.db.get(
      `SELECT count(*) AS n FROM messages
       WHERE chat_id = ? AND seq > ? AND role = 'bot' AND status NOT IN ('pending', 'streaming')`,
      chatId,
      chat.readSeq,
    );
    const message = last ? this.#toMessage(last) : null;
    chat.lastMessage = message && {
      id: message.id,
      role: message.role,
      botId: message.botId,
      authorName: message.authorName,
      text: message.error ? message.error.message : plainPreview(message.text),
      status: message.status,
      attachment: message.attachments[0]?.kind ?? null,
      createdAt: message.createdAt,
    };
    chat.unread = Number(unread?.['n'] ?? 0);
    chat.activityAt = Math.max(message?.createdAt ?? 0, patch.activityAt ?? 0) || current.activityAt;
    return this.saveChat(chat);
  }

  deleteChat(chatId: string): void {
    const files = this.#filesInChat(chatId);
    this.db.transaction(() => {
      this.#deleteChatMessages(chatId);
      this.db.run('DELETE FROM chats WHERE id = ?', chatId);
    });
    this.chats.delete(chatId);
    this.deleteUnusedFiles(files);
    this.onEvent({ type: 'chat-deleted', id: chatId });
  }

  clearChat(chatId: string, keepStarred: boolean): void {
    const files = this.#filesInChat(chatId);
    const kept = keepStarred
      ? this.db.all('SELECT id FROM messages WHERE chat_id = ? AND starred = 1', chatId).map((r) => String(r['id']))
      : [];
    this.db.transaction(() => this.#deleteChatMessages(chatId, keepStarred));
    this.deleteUnusedFiles(files);
    this.onEvent({ type: 'chat-cleared', chatId, keptIds: kept });
    this.refreshChat(chatId);
  }

  #filesInChat(chatId: string): string[] {
    return this.db
      .all(
        `SELECT DISTINCT file_id FROM message_files
         WHERE message_id IN (SELECT id FROM messages WHERE chat_id = ?)`,
        chatId,
      )
      .map((row) => String(row['file_id']));
  }

  #deleteChatMessages(chatId: string, keepStarred = false): void {
    const which = keepStarred ? 'chat_id = ? AND starred = 0' : 'chat_id = ?';
    this.db.run(`DELETE FROM message_files WHERE message_id IN (SELECT id FROM messages WHERE ${which})`, chatId);
    this.db.run(`DELETE FROM messages WHERE ${which}`, chatId);
  }

  // ---- Messages -----------------------------------------------------------------------------

  insertMessage(input: NewMessage): Message {
    const rev = this.nextRev();
    const seq = this.db.transaction(() => {
      const { lastId } = this.db.run(
        `INSERT INTO messages
           (id, chat_id, client_id, role, bot_id, text, thinking, status, event, starred, folded, data, created_at, rev)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        input.id,
        input.chatId,
        input.clientId,
        input.role,
        input.botId,
        input.text,
        input.thinking,
        input.status,
        input.event,
        input.starred ? 1 : 0,
        input.role === 'event' ? '' : foldText(input.text),
        messageData(input),
        input.createdAt,
        rev,
      );
      for (const file of input.attachments) {
        this.db.run('INSERT OR IGNORE INTO message_files (message_id, file_id) VALUES (?, ?)', input.id, file.id);
      }
      return lastId;
    });
    const message = { ...input, seq, rev };
    this.onEvent({ type: 'message', message });
    return message;
  }

  /** Writes a message without telling anyone. Used while a reply is still growing. */
  writeMessage(message: Message): void {
    this.db.run(
      `UPDATE messages SET text = ?, thinking = ?, status = ?, starred = ?, folded = ?, data = ?, created_at = ?, rev = ?
       WHERE id = ?`,
      message.text,
      message.thinking,
      message.status,
      message.starred ? 1 : 0,
      message.role === 'event' ? '' : foldText(message.text),
      messageData(message),
      message.createdAt,
      message.rev,
      message.id,
    );
  }

  saveMessage(message: Message): Message {
    message.rev = this.nextRev();
    this.writeMessage(message);
    this.onEvent({ type: 'message', message: { ...message } });
    return message;
  }

  getMessage(id: string): Message | null {
    const live = this.live.get(id);
    if (live) return live;
    const row = this.db.get('SELECT * FROM messages WHERE id = ?', id);
    return row ? this.#toMessage(row) : null;
  }

  messageByClientId(clientId: string): Message | null {
    const row = this.db.get('SELECT * FROM messages WHERE client_id = ?', clientId);
    return row ? this.#toMessage(row) : null;
  }

  /** Oldest first. */
  messagesBefore(chatId: string, beforeSeq: number, limit: number): Message[] {
    return this.db
      .all('SELECT * FROM messages WHERE chat_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?', chatId, beforeSeq, limit)
      .reverse()
      .map((row) => this.#toMessage(row));
  }

  messagesAfter(chatId: string, afterSeq: number, limit: number): Message[] {
    return this.db
      .all('SELECT * FROM messages WHERE chat_id = ? AND seq > ? ORDER BY seq LIMIT ?', chatId, afterSeq, limit)
      .map((row) => this.#toMessage(row));
  }

  /** Everything since the last "New topic" line before the given position. */
  messagesInTopic(chatId: string, beforeSeq: number): Message[] {
    const divider = this.db.get(
      `SELECT max(seq) AS seq FROM messages WHERE chat_id = ? AND seq < ? AND event = 'topic'`,
      chatId,
      beforeSeq,
    );
    return this.db
      .all(
        `SELECT * FROM messages WHERE chat_id = ? AND seq > ? AND seq < ? AND role != 'event' ORDER BY seq`,
        chatId,
        Number(divider?.['seq'] ?? 0),
        beforeSeq,
      )
      .map((row) => this.#toMessage(row));
  }

  lastUserMessage(chatId: string): Message | null {
    const row = this.db.get(
      `SELECT * FROM messages WHERE chat_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1`,
      chatId,
    );
    return row ? this.#toMessage(row) : null;
  }

  /** Your messages above a reply that still show an earlier tick. */
  messagesToTick(chatId: string, beforeSeq: number, to: 'delivered' | 'read'): Message[] {
    const from = to === 'read' ? `('sent', 'delivered')` : `('sent')`;
    return this.db
      .all(
        `SELECT * FROM messages WHERE chat_id = ? AND seq < ? AND role = 'user' AND status IN ${from}`,
        chatId,
        beforeSeq,
      )
      .map((row) => this.#toMessage(row));
  }

  unfinishedMessages(): Message[] {
    return this.db
      .all(`SELECT * FROM messages WHERE status IN ('pending', 'streaming')`)
      .map((row) => this.#toMessage(row));
  }

  starredMessages(limit: number): Message[] {
    return this.db
      .all('SELECT * FROM messages WHERE starred = 1 ORDER BY seq DESC LIMIT ?', limit)
      .map((row) => this.#toMessage(row));
  }

  /** Finds messages that contain every word, ignoring case and accents. Newest first. */
  searchMessages(query: string, limit: number, chatId: string | null = null): Message[] {
    const words = foldText(query).split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return [];
    const where = words.map(() => 'instr(folded, ?) > 0').join(' AND ');
    const values: (string | number)[] = [...words];
    if (chatId) values.push(chatId);
    return this.db
      .all(
        `SELECT * FROM messages
         WHERE ${where} AND role != 'event' ${chatId ? 'AND chat_id = ?' : ''} ORDER BY seq DESC LIMIT ?`,
        ...values,
        limit,
      )
      .map((row) => this.#toMessage(row));
  }

  deleteMessages(chatId: string, ids: string[]): void {
    if (!ids.length) return;
    const files = new Set<string>();
    this.db.transaction(() => {
      for (const id of ids) {
        for (const row of this.db.all('SELECT file_id FROM message_files WHERE message_id = ?', id)) {
          files.add(String(row['file_id']));
        }
        this.db.run('DELETE FROM message_files WHERE message_id = ?', id);
        this.db.run('DELETE FROM messages WHERE id = ? AND chat_id = ?', id, chatId);
      }
    });
    this.deleteUnusedFiles([...files]);
    this.onEvent({ type: 'messages-deleted', chatId, ids });
  }

  #toMessage(row: Row): Message {
    const id = String(row['id']);
    const live = this.live.get(id);
    if (live) return { ...live };
    const data = JSON.parse(String(row['data'])) as MessageData;
    return {
      id,
      chatId: String(row['chat_id']),
      seq: Number(row['seq']),
      clientId: row['client_id'] === null ? null : String(row['client_id']),
      role: String(row['role']) as Message['role'],
      botId: row['bot_id'] === null ? null : String(row['bot_id']),
      text: String(row['text']),
      thinking: String(row['thinking']),
      status: String(row['status']) as MessageStatus,
      event: row['event'] === null ? null : (String(row['event']) as Message['event']),
      starred: row['starred'] === 1,
      createdAt: Number(row['created_at']),
      rev: Number(row['rev']),
      ...data,
    };
  }

  // ---- Files --------------------------------------------------------------------------------

  filePath(id: string): string {
    return join(this.filesDir, id);
  }

  insertFile(file: Attachment, content: string | null): void {
    this.db.run(
      `INSERT INTO files (id, kind, name, mime, size, width, height, pages, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      file.id,
      file.kind,
      file.name,
      file.mime,
      file.size,
      file.width,
      file.height,
      file.pages,
      content,
      Date.now(),
    );
  }

  getFile(id: string): Attachment | null {
    const row = this.db.get('SELECT id, kind, name, mime, size, width, height, pages FROM files WHERE id = ?', id);
    if (!row) return null;
    return {
      id: String(row['id']),
      kind: String(row['kind']) as AttachmentKind,
      name: String(row['name']),
      mime: String(row['mime']),
      size: Number(row['size']),
      width: row['width'] === null ? null : Number(row['width']),
      height: row['height'] === null ? null : Number(row['height']),
      pages: row['pages'] === null ? null : Number(row['pages']),
    };
  }

  /** The text inside a text file or PDF, read when it was uploaded. */
  fileContent(id: string): string | null {
    const row = this.db.get('SELECT content FROM files WHERE id = ?', id);
    return row && row['content'] !== null ? String(row['content']) : null;
  }

  saveFileContent(id: string, content: string): void {
    this.db.run('UPDATE files SET content = ? WHERE id = ?', content, id);
  }

  #avatarFiles(): Set<string> {
    const used = new Set<string>();
    const avatars = [
      this.settings.profileAvatar,
      ...[...this.bots.values()].map((bot) => bot.avatar),
      ...[...this.chats.values()].map((chat) => chat.avatar),
    ];
    for (const avatar of avatars) if (avatar?.fileId) used.add(avatar.fileId);
    return used;
  }

  /** Deletes the given files unless a message or a picture still uses them. */
  deleteUnusedFiles(ids: string[]): void {
    const avatars = this.#avatarFiles();
    for (const id of ids) {
      if (avatars.has(id)) continue;
      if (this.db.get('SELECT 1 AS used FROM message_files WHERE file_id = ? LIMIT 1', id)) continue;
      this.db.run('DELETE FROM files WHERE id = ?', id);
      rmSync(this.filePath(id), { force: true });
    }
  }

  /** Uploads that never became part of a message. */
  deleteAbandonedFiles(olderThan: number): void {
    const rows = this.db.all(
      `SELECT id FROM files WHERE created_at < ? AND id NOT IN (SELECT file_id FROM message_files)`,
      olderThan,
    );
    this.deleteUnusedFiles(rows.map((row) => String(row['id'])));
  }

  isUnfinished(message: Message): boolean {
    return UNFINISHED.includes(message.status);
  }
}

function messageData(message: NewMessage): string {
  const data: MessageData = {
    authorName: message.authorName,
    attachments: message.attachments,
    quote: message.quote,
    error: message.error,
    meta: message.meta,
    reaction: message.reaction,
    forwarded: message.forwarded,
    edited: message.edited,
  };
  return JSON.stringify(data);
}
