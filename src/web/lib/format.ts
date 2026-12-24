import type { Bot, Chat, MessagePreview } from '../../shared/types.ts';

/** Dates, times and names, the way this device writes them. */

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'numeric', year: 'numeric' });
const longDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const number = new Intl.NumberFormat();

export const formatTime = (at: number): string => time.format(at);
export const formatNumber = (value: number): string => number.format(value);

/** Whole calendar days between then and now. */
export function daysAgo(at: number, now = Date.now()): number {
  const day = (value: number): number => {
    const date = new Date(value);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  };
  return day(now) - day(at);
}

/** For the line between two days in a chat. */
export function formatDay(at: number): string {
  const days = daysAgo(at);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return days > 1 && days < 7 ? weekday.format(at) : longDate.format(at);
}

/** For the chat list: a time today, a day this week, or a date. */
export function formatWhen(at: number): string {
  const days = daysAgo(at);
  if (days <= 0) return formatTime(at);
  if (days === 1) return 'Yesterday';
  return days < 7 ? weekday.format(at) : shortDate.format(at);
}

export function formatMoment(at: number): string {
  const days = daysAgo(at);
  const day = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : longDate.format(at);
  return `${day} at ${formatTime(at)}`;
}

export function formatDuration(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min ${seconds % 60} s` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Whether a text is read from right to left, like Arabic or Hebrew. The first letter outside of code decides, as in browsers. */
export function isRightToLeft(text: string): boolean {
  const letter = /\p{L}/u.exec(text.replace(/```[\s\S]*?(?:```|$)/g, ''))?.[0] ?? '';
  return /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u.test(letter);
}

/** 200000 → "200k", 1048576 → "1M". */
export function formatTokens(count: number): string {
  if (count >= 950_000) return `${Number((count / 1_000_000).toFixed(1))}M`;
  return count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${formatNumber(count)} ${count === 1 ? one : many}`;

export function chatName(chat: Chat, bots: Record<string, Bot>): string {
  if (chat.kind === 'group') return chat.name;
  return bots[chat.botIds[0] ?? '']?.name ?? 'Deleted contact';
}

export const FILE_WORDS = { image: 'Photo', pdf: 'PDF', text: 'Document' } as const;

/** The grey line under a name in the chat list. */
export function previewText(preview: MessagePreview): string {
  if (preview.text) return preview.text;
  if (preview.attachment) return FILE_WORDS[preview.attachment];
  switch (preview.status) {
    case 'error':
      return 'Couldn’t answer';
    case 'stopped':
    case 'interrupted':
      return 'Stopped';
    default:
      return '';
  }
}
