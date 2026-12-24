/** Types shared by the server and the website. */

export type ProviderKind = 'anthropic' | 'openai' | 'gemini' | 'ollama' | 'compatible';

export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** What we know about one model. `null` means the service did not say. */
export interface ModelInfo {
  id: string;
  name: string;
  /** Used to group long lists, for example "Anthropic" inside OpenRouter. */
  family?: string;
  /** A short fact for the list, for example "8B parameters". */
  detail?: string;
  contextLength: number | null;
  maxOutput: number | null;
  images: boolean | null;
  pdfs: boolean | null;
  thinking: boolean | null;
  /** Effort levels the model accepts. Empty when it has none, or when the service did not say. */
  efforts: Effort[];
  free?: boolean;
  /** Set when the maker has announced that the model is going away. */
  deprecated?: boolean;
  /** Seconds since 1970. Used to show the newest models first. */
  createdAt?: number | null;
  /** Size on disk in bytes, for models on your own computer. */
  sizeBytes?: number | null;
  /** Runs in the maker's cloud, although the program that offers it is on your own computer. */
  remote?: boolean;
  /** The maker can answer with another of its models when this one declines a request. */
  refusalFallback?: boolean;
}

export interface Provider {
  id: string;
  presetId: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string;
  hasKey: boolean;
  /** Last four characters of the saved key, so you can tell which one it is. */
  keyTail: string | null;
  status: 'unknown' | 'ok' | 'error';
  statusMessage: string | null;
  checkedAt: number | null;
  createdAt: number;
  rev: number;
}

export interface Avatar {
  /** An emoji or one or two letters. */
  text: string;
  /** Index into the avatar colour list. */
  color: number;
  /** Id of an uploaded picture, which wins over `text`. */
  fileId: string | null;
}

export interface Bot {
  id: string;
  name: string;
  about: string;
  avatar: Avatar;
  providerId: string | null;
  model: string;
  modelInfo: ModelInfo | null;
  instructions: string;
  memory: string;
  effort: Effort | null;
  showThinking: boolean;
  temperature: number | null;
  /** How many tokens of the chat to send. `null` uses the model's own limit. */
  contextLimit: number | null;
  createdAt: number;
  rev: number;
}

export type GroupRespond = 'everyone' | 'mentions';
export type GroupTurns = 'one-by-one' | 'together';

export interface Chat {
  id: string;
  kind: 'direct' | 'group';
  /** Groups only. A direct chat uses the bot's name. */
  name: string;
  avatar: Avatar | null;
  description: string;
  botIds: string[];
  respond: GroupRespond;
  turns: GroupTurns;
  /** Lets a bot bring in another bot by mentioning it. */
  botsCanMention: boolean;
  pinnedAt: number | null;
  archived: boolean;
  muted: boolean;
  unread: number;
  /** Everything up to this position has been read. */
  readSeq: number;
  markedUnread: boolean;
  lastMessage: MessagePreview | null;
  /** Bots that are writing in this chat right now. */
  typing: string[];
  /** Orders the chat list. */
  activityAt: number;
  createdAt: number;
  rev: number;
}

export interface MessagePreview {
  id: string;
  role: Message['role'];
  botId: string | null;
  authorName: string;
  text: string;
  status: MessageStatus;
  attachment: Attachment['kind'] | null;
  createdAt: number;
}

export type AttachmentKind = 'image' | 'pdf' | 'text';

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  /** PDFs only. */
  pages: number | null;
}

export interface Quote {
  messageId: string;
  authorName: string;
  /** The bot that wrote it, or `null` when you did. */
  botId: string | null;
  text: string;
  attachment: Attachment | null;
}

/**
 * Yours: `sent` (saved), `delivered` (the AI service took it), `read` (an answer has started).
 * A bot's: `pending` (nothing to show yet), `streaming`, then how it ended.
 */
export type MessageStatus =
  | 'sent'
  | 'delivered'
  | 'read'
  | 'pending'
  | 'streaming'
  | 'done'
  | 'stopped'
  | 'interrupted'
  | 'error';

export type ErrorCode =
  | 'no_provider'
  | 'no_model'
  | 'auth'
  | 'billing'
  | 'permission'
  | 'rate_limit'
  | 'not_found'
  | 'context_length'
  | 'overloaded'
  | 'network'
  | 'timeout'
  | 'bad_request'
  | 'refusal'
  | 'filtered'
  | 'empty'
  | 'server';

export interface MessageError {
  code: ErrorCode;
  /** A sentence that says what happened. */
  message: string;
  /** What the service itself said, when that helps. */
  detail: string | null;
}

export interface MessageMeta {
  model?: string;
  modelName?: string;
  providerName?: string;
  /** Set when another model finished the reply. */
  answeredBy?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Milliseconds from the request to the first visible text, and to the end. */
  firstTokenMs?: number;
  totalMs?: number;
  /** Milliseconds spent thinking before the first visible text. */
  thinkingMs?: number;
  /** Something you should know about this reply, such as "It stopped at its length limit". */
  notice?: string;
  /** Who wrote a forwarded message. */
  forwardedFrom?: string;
}

export interface Message {
  id: string;
  chatId: string;
  /** Position in the chat. Always grows. */
  seq: number;
  /** Chosen by the device that sent it, so that sending twice creates one message. */
  clientId: string | null;
  /** `event` is a line in the middle of the chat, such as "New topic". */
  role: 'user' | 'bot' | 'event';
  botId: string | null;
  /** The bot's name when it wrote this. Still shown after the bot is deleted. */
  authorName: string;
  text: string;
  thinking: string;
  attachments: Attachment[];
  quote: Quote | null;
  status: MessageStatus;
  error: MessageError | null;
  meta: MessageMeta;
  starred: boolean;
  reaction: string | null;
  forwarded: boolean;
  edited: boolean;
  /** `topic` marks where a new topic starts: bots don't see anything above it. */
  event: 'topic' | 'info' | null;
  createdAt: number;
  rev: number;
}

export interface Settings {
  profileName: string;
  profileAbout: string;
  profileAvatar: Avatar;
  /** IANA name, for example "Europe/Lisbon". Sent by your devices so bots know today's date. */
  timeZone: string;
  rev: number;
}

export interface Snapshot {
  settings: Settings;
  providers: Provider[];
  bots: Bot[];
  chats: Chat[];
  pulls: PullProgress[];
  /** Changes with every update of the website, so open pages know when to reload. */
  build: string;
}

/** A model being downloaded by Ollama. */
export interface PullProgress {
  id: string;
  providerId: string;
  model: string;
  status: string;
  completed: number;
  total: number;
  state: 'running' | 'done' | 'error';
  error: string | null;
}

export type ServerEvent =
  | { type: 'hello'; snapshot: Snapshot }
  | { type: 'settings'; settings: Settings }
  | { type: 'provider'; provider: Provider }
  | { type: 'provider-deleted'; id: string }
  | { type: 'bot'; bot: Bot }
  | { type: 'bot-deleted'; id: string }
  | { type: 'chat'; chat: Chat }
  | { type: 'chat-deleted'; id: string }
  | { type: 'message'; message: Message }
  | { type: 'messages-deleted'; chatId: string; ids: string[] }
  | { type: 'chat-cleared'; chatId: string; keptIds: string[] }
  | {
      type: 'delta';
      chatId: string;
      messageId: string;
      rev: number;
      /** Length of the text before this piece. A mismatch means the client missed something. */
      textAt: number;
      text: string;
      thinkingAt: number;
      thinking: string;
    }
  | { type: 'pull'; pull: PullProgress }
  | { type: 'signed-out' }
  | { type: 'pong' };

export type ClientEvent = { type: 'ping' } | { type: 'read'; chatId: string; seq: number };

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  current: boolean;
}

/** What a browser learns before it signs in. */
export interface GateState {
  state: 'setup' | 'login' | 'ready';
  /** Setup from another device needs the code shown where the server runs. */
  needsCode: boolean;
  version: string;
}

export interface FoundServer {
  presetId: string;
  baseUrl: string;
  models: number;
}

export interface SearchHit {
  message: Message;
  /** The text around the match. */
  snippet: string;
}

export interface ApiErrorBody {
  error: string;
  code?: string;
}
