import { readFile } from 'node:fs/promises';
import { presetById } from '../shared/presets.ts';
import { joinNames, truncate } from '../shared/text.ts';
import type { Attachment, Bot, Chat, Message, ModelInfo } from '../shared/types.ts';
import { readPdfText } from './files.ts';
import type { Turn, TurnPart } from './providers/types.ts';
import type { Store } from './store.ts';

/** Text sent with every message when you haven't set a limit. Keeps long chats fast and affordable. */
const DEFAULT_HISTORY_TOKENS = 80_000;
const MAX_IMAGES = 20;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const IMAGE_TOKENS = 1600;
const PDF_PAGE_TOKENS = 2500;
const MAX_FILE_CHARS = 400_000;

export interface ContextOptions {
  chat: Chat;
  bot: Bot;
  info: ModelInfo | null;
  /** The reply's own position. Only messages above it count. */
  beforeSeq: number;
  /** Raised after the service says the chat is too long. Each step halves what is sent. */
  squeeze: number;
  /** `text` leaves pictures out and sends the words inside PDFs, for models that refused them. */
  attachments: 'native' | 'text';
}

export interface Context {
  system: string;
  turns: Turn[];
  /** Whether there is something left to leave out. */
  canSqueeze: boolean;
  hasNativeAttachments: boolean;
  /** You just sent a picture to a model that can't see. */
  unseenPicture: boolean;
}

/** A careful guess: about four letters per token in Latin scripts, about one character in Chinese or Japanese. */
export function estimateTokens(text: string): number {
  let latin = 0;
  let middle = 0;
  let wide = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x250) latin++;
    else if (code < 0x2e80) middle++;
    else wide++;
  }
  return Math.ceil(latin / 3.6 + middle / 2 + wide * 1.1);
}

/**
 * Picks where to start when a chat is too long. It cuts in large steps, so the start stays the same
 * for many messages in a row and the service can keep reusing what it has already read.
 */
export function cutPoint(costs: number[], cap: number): number {
  const total = costs.reduce((sum, cost) => sum + cost, 0);
  if (total <= cap) return 0;
  const step = Math.max(1, cap * 0.4);
  const drop = Math.ceil((total - cap) / step) * step;
  let dropped = 0;
  let index = 0;
  while (index < costs.length - 1 && dropped < drop) dropped += costs[index++]!;
  return index;
}

export async function buildContext(store: Store, options: ContextOptions): Promise<Context> {
  const { chat, bot, info, beforeSeq } = options;
  const messages = store
    .messagesInTopic(chat.id, beforeSeq)
    .filter((message) => !store.isUnfinished(message) && (message.text.trim() || message.attachments.length));

  const imagesAllowed = options.attachments === 'native' && info?.images !== false;
  const pdfsAllowed = options.attachments === 'native' && info?.pdfs === true;

  const textCosts = messages.map((message) => estimateTokens(message.text) + (message.quote ? 100 : 0) + 8);
  const fullCosts = messages.map(
    (message, i) =>
      textCosts[i]! +
      message.attachments.reduce((sum, file) => sum + attachmentTokens(file, imagesAllowed, pdfsAllowed), 0),
  );

  let start = 0;
  if (!bot.contextLimit) start = cutPoint(textCosts, DEFAULT_HISTORY_TOKENS);
  const limit = Math.min(bot.contextLimit ?? Infinity, info?.contextLength ?? Infinity);
  if (Number.isFinite(limit)) {
    const reserve = Math.min(info?.maxOutput ?? 8192, limit * 0.25, 16_000);
    const system = estimateTokens(bot.instructions + bot.memory) + 500;
    start = Math.max(start, cutPoint(fullCosts, Math.max(limit * 0.9 - reserve - system, limit * 0.2)));
  }
  if (options.squeeze > 0) {
    const sent = fullCosts.slice(start);
    const total = sent.reduce((sum, cost) => sum + cost, 0);
    let left = total * 0.5 ** options.squeeze;
    let index = messages.length - 1;
    while (index > start && left - fullCosts[index]! > 0) left -= fullCosts[index--]!;
    start = Math.max(start, Math.min(index + 1, messages.length - 1));
  }
  // A chat has to start with something that was said to the bot.
  while (start < messages.length - 1 && messages[start]!.botId === bot.id) start++;

  const kept = messages.slice(start);
  const sendable = pickAttachments(kept, imagesAllowed, pdfsAllowed);
  const turns: Turn[] = [];
  let hasNativeAttachments = false;
  for (const message of kept) {
    const own = message.role === 'bot' && message.botId === bot.id;
    const role = own ? 'assistant' : 'user';
    const parts: TurnPart[] = [];
    if (own) {
      if (!message.text.trim()) continue;
      parts.push({ type: 'text', text: message.text });
    } else {
      for (const file of message.attachments) {
        const part = await attachmentPart(store, file, sendable.has(file.id), pdfsAllowed);
        if (part.type !== 'text') hasNativeAttachments = true;
        parts.push(part);
      }
      const text = userText(message, chat);
      if (text) parts.push({ type: 'text', text });
    }
    const last = turns[turns.length - 1];
    if (last?.role === role) last.parts.push(...parts);
    else turns.push({ role, parts });
  }
  if (turns[0]?.role === 'assistant') turns.shift();
  if (turns[turns.length - 1]?.role !== 'user') {
    // Happens when you delete your own message and ask for the answer again.
    turns.push({ role: 'user', parts: [{ type: 'text', text: 'Please continue.' }] });
  }

  return {
    system: systemPrompt(store, chat, bot, start > 0),
    turns: turns.map(joinTexts),
    canSqueeze: kept.length > 1,
    hasNativeAttachments,
    unseenPicture:
      info?.images === false &&
      kept.slice(kept.findLastIndex((message) => message.botId === bot.id) + 1).some(hasPicture),
  };
}

/** Neighbouring texts become one, so that every service gets the simplest form. */
function joinTexts(turn: Turn): Turn {
  const parts: TurnPart[] = [];
  for (const part of turn.parts) {
    const last = parts[parts.length - 1];
    if (part.type === 'text' && last?.type === 'text') {
      parts[parts.length - 1] = { type: 'text', text: `${last.text}\n\n${part.text}` };
    } else {
      parts.push(part);
    }
  }
  return { role: turn.role, parts };
}

function userText(message: Message, chat: Chat): string {
  const lines: string[] = [];
  const speaker = chat.kind === 'group' ? `${message.authorName || 'User'}: ` : '';
  if (message.forwarded) {
    lines.push(`[Forwarded${message.meta.forwardedFrom ? ` from ${message.meta.forwardedFrom}` : ''}]`);
  }
  if (message.quote) {
    const { authorName, text, attachment } = message.quote;
    const what = text ? `“${truncate(text, 1000)}”` : attachment ? `a file named ${attachment.name}` : 'a message';
    lines.push(`[Replying to ${authorName}: ${what}]`);
  }
  if (message.text.trim()) lines.push(message.text);
  return lines.length ? speaker + lines.join('\n') : speaker.trim() && message.attachments.length ? `${speaker}(sent a file)` : '';
}

function hasPicture(message: Message): boolean {
  return message.attachments.some((file) => file.kind === 'image');
}

function attachmentTokens(file: Attachment, images: boolean, pdfs: boolean): number {
  if (file.kind === 'image') return images ? IMAGE_TOKENS : 30;
  if (file.kind === 'pdf') return (file.pages ?? 10) * (pdfs ? PDF_PAGE_TOKENS : 600);
  return Math.min(file.size, MAX_FILE_CHARS) / 3.6;
}

/** Sends the newest pictures and PDFs again with every message, up to a sensible total. */
function pickAttachments(messages: Message[], images: boolean, pdfs: boolean): Set<string> {
  const picked = new Set<string>();
  let imageCount = 0;
  let bytes = 0;
  for (const message of [...messages].reverse()) {
    for (const file of message.attachments) {
      if (picked.has(file.id)) continue;
      const wanted = file.kind === 'image' ? images && imageCount < MAX_IMAGES : file.kind === 'pdf' && pdfs;
      if (!wanted || (picked.size > 0 && bytes + file.size > MAX_ATTACHMENT_BYTES)) continue;
      picked.add(file.id);
      bytes += file.size;
      if (file.kind === 'image') imageCount++;
    }
  }
  return picked;
}

async function attachmentPart(store: Store, file: Attachment, native: boolean, pdfs: boolean): Promise<TurnPart> {
  const missing = (note: string): TurnPart => ({ type: 'text', text: `[${note}]` });
  if (file.kind === 'image') {
    if (!native) return missing(`A picture named “${file.name}” was sent here, but you can’t see it.`);
    const data = await readFile(store.filePath(file.id)).catch(() => null);
    return data
      ? { type: 'image', name: file.name, mime: file.mime, data }
      : missing(`A picture named “${file.name}” was sent here, but it is gone.`);
  }
  if (file.kind === 'pdf' && native && pdfs) {
    const data = await readFile(store.filePath(file.id)).catch(() => null);
    if (data) return { type: 'pdf', name: file.name, data };
  }
  const content = await fileText(store, file);
  if (!content?.trim()) {
    return missing(`A file named “${file.name}” was sent here, but there was no text in it to read.`);
  }
  const text = content.length > MAX_FILE_CHARS ? `${content.slice(0, MAX_FILE_CHARS)}\n[The rest was left out.]` : content;
  return { type: 'text', text: `<file name="${file.name.replace(/"/g, "'")}">\n${text}\n</file>` };
}

/** Reads the words out of a PDF the first time a model needs them, and remembers them. */
async function fileText(store: Store, file: Attachment): Promise<string | null> {
  const known = store.fileContent(file.id);
  if (known !== null || file.kind !== 'pdf') return known;
  const data = await readFile(store.filePath(file.id)).catch(() => null);
  if (!data) return null;
  const text = await readPdfText(data);
  store.saveFileContent(file.id, text);
  return text;
}

function systemPrompt(store: Store, chat: Chat, bot: Bot, shortened: boolean): string {
  const { settings } = store;
  const user = settings.profileName.trim();
  const provider = bot.providerId ? store.providers.get(bot.providerId) : undefined;
  const service = provider?.name ?? presetById(provider?.presetId ?? '')?.name;
  const modelName = bot.modelInfo?.name ?? bot.model;
  const parts: string[] = [];

  parts.push(
    `You are ${bot.name}, chatting with ${user || 'the user'} in a messaging app. ` +
      `You run on the AI model ${modelName}${service ? ` from ${service}` : ''}; say so if asked.`,
  );
  parts.push(
    'Write the way people do in a chat: answer directly, keep it short when the question is small, and take the space ' +
      'you need when it isn’t. Markdown is displayed, including lists, tables, code blocks and LaTeX math ' +
      'in $…$ or $$…$$. Reply in the language of the message you are answering.',
  );
  if (chat.kind === 'group') {
    const others = chat.botIds
      .filter((id) => id !== bot.id)
      .map((id) => store.bots.get(id))
      .filter((other) => other !== undefined);
    const names = others.map((other) => (other.about ? `${other.name} (${truncate(other.about, 80)})` : other.name));
    let text =
      `This is the group chat “${chat.name}” with ${user || 'the user'}` +
      `${names.length ? ` and other AI assistants: ${joinNames(names)}` : ''}. ` +
      'Every message from someone else starts with their name. Write only your own message, without your name in front. ' +
      'Never write messages for the others. Add something new instead of repeating what was already said.';
    if (chat.botsCanMention && others.length) {
      text += ` To hand over to another assistant, mention them, for example @${others[0]!.name}. Only do that when it helps.`;
    }
    parts.push(text);
    if (chat.description.trim()) parts.push(`About this group:\n${chat.description.trim()}`);
  }
  if (settings.profileAbout.trim()) parts.push(`About ${user || 'the user'}:\n${settings.profileAbout.trim()}`);
  if (bot.instructions.trim()) parts.push(`Your instructions:\n${bot.instructions.trim()}`);
  if (bot.memory.trim()) parts.push(`Things you remember from earlier:\n${bot.memory.trim()}`);
  if (shortened) parts.push('The beginning of this chat is left out because it became long.');
  parts.push(`Today is ${today(settings.timeZone)}.`);
  return parts.join('\n\n');
}

function today(timeZone: string): string {
  const format = (zone: string): string =>
    new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: zone }).format(new Date());
  try {
    return format(timeZone);
  } catch {
    return format('UTC');
  }
}
