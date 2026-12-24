import { formatBytes } from '../shared/text.ts';
import type { Chat, Message } from '../shared/types.ts';
import type { Store } from './store.ts';

/** Writes a chat out as plain text, one message after the other. */
export function exportChat(store: Store, chat: Chat): { name: string; text: string } {
  const title = chatTitle(store, chat);
  const { settings } = store;
  const you = settings.profileName || 'You';
  let format: Intl.DateTimeFormat;
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: settings.timeZone });
  } catch {
    format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
  }
  const lines: string[] = [];
  let after = 0;
  for (;;) {
    const page = store.messagesAfter(chat.id, after, 500);
    for (const message of page) lines.push(describe(message, you, format));
    if (page.length < 500) break;
    after = page[page.length - 1]!.seq;
  }
  return { name: `Chat with ${title}.txt`, text: `Chat with ${title}\n\n${lines.join('\n\n')}\n` };
}

export function chatTitle(store: Store, chat: Chat): string {
  return chat.kind === 'group' ? chat.name : (store.bots.get(chat.botIds[0] ?? '')?.name ?? 'Unknown');
}

function describe(message: Message, you: string, format: Intl.DateTimeFormat): string {
  if (message.role === 'event') return `— ${message.text} —`;
  const author = message.role === 'user' ? you : message.authorName;
  const parts = [
    ...(message.quote ? [`> ${message.quote.authorName}: ${message.quote.text || message.quote.attachment?.name || ''}`] : []),
    ...message.attachments.map((file) => `[${file.name}, ${formatBytes(file.size)}]`),
    ...(message.text ? [message.text] : []),
    ...(message.error ? [`[${message.error.message}]`] : []),
  ];
  return `[${format.format(message.createdAt)}] ${author}: ${parts.join('\n')}`;
}
