import type { Message, ServerEvent } from '../../shared/types.ts';

/** The part of a chat that is loaded on this device: in order, and without gaps. */
export interface Thread {
  messages: Message[];
  hasOlder: boolean;
  hasNewer: boolean;
}

type Piece = Extract<ServerEvent, { type: 'delta' }>;

/** Most changes concern the newest messages, so this looks from the end. */
function indexOf(messages: Message[], id: string): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.id === id) return i;
  return -1;
}

/** Adds a message, or replaces it when this version is newer. */
export function upsert(thread: Thread, message: Message): Thread {
  const { messages } = thread;
  const known = indexOf(messages, message.id);
  if (known >= 0) {
    if (messages[known]!.rev >= message.rev) return thread;
    const next = messages.slice();
    next[known] = message;
    return { ...thread, messages: next };
  }
  let at = messages.length;
  while (at > 0 && messages[at - 1]!.seq > message.seq) at--;
  // Outside of what is loaded, where unknown messages may lie in between.
  if (at === messages.length && thread.hasNewer) return thread;
  if (at === 0 && messages.length > 0 && thread.hasOlder) return thread;
  return { ...thread, messages: [...messages.slice(0, at), message, ...messages.slice(at)] };
}

/** Adds the next piece of a growing reply. Returns `null` when something in between is missing. */
export function addPiece(thread: Thread, piece: Piece): Thread | null {
  const at = indexOf(thread.messages, piece.messageId);
  if (at < 0) return thread;
  const message = thread.messages[at]!;
  if (message.rev >= piece.rev) return thread;
  if (message.text.length !== piece.textAt || message.thinking.length !== piece.thinkingAt) return null;
  const messages = thread.messages.slice();
  messages[at] = {
    ...message,
    text: message.text + piece.text,
    thinking: message.thinking + piece.thinking,
    rev: piece.rev,
  };
  return { ...thread, messages };
}

export function removeMessages(thread: Thread, ids: Iterable<string>): Thread {
  const gone = new Set(ids);
  const messages = thread.messages.filter((message) => !gone.has(message.id));
  return messages.length === thread.messages.length ? thread : { ...thread, messages };
}

/**
 * Puts a freshly fetched page in the place of what was loaded. Live events can be faster than the page,
 * so whatever arrived since the request started (`before`) is kept when it's newer.
 */
export function replaceWith(before: Thread | undefined, now: Thread | undefined, page: Thread): Thread {
  if (!now) return page;
  const live = new Map(now.messages.map((message) => [message.id, message]));
  let next: Thread = {
    ...page,
    messages: page.messages.map((message) => {
      const other = live.get(message.id);
      return other && other.rev > message.rev ? other : message;
    }),
  };
  if (page.hasNewer) return next;
  const old = new Set(before?.messages.map((message) => message.id));
  const last = page.messages.at(-1);
  for (const message of now.messages) {
    if (!old.has(message.id) && (!last || message.seq > last.seq)) next = upsert(next, message);
  }
  return next;
}

export function addOlder(thread: Thread, page: Thread): Thread {
  const first = thread.messages[0];
  const older = first ? page.messages.filter((message) => message.seq < first.seq) : page.messages;
  return { ...thread, messages: [...older, ...thread.messages], hasOlder: page.hasOlder };
}

export function addNewer(thread: Thread, page: Thread): Thread {
  const last = thread.messages.at(-1);
  const newer = last ? page.messages.filter((message) => message.seq > last.seq) : page.messages;
  return { ...thread, messages: [...thread.messages, ...newer], hasNewer: page.hasNewer };
}
