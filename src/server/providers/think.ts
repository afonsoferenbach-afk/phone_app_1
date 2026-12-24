import type { StreamEvent } from './types.ts';

const OPEN = ['<think>', '<thinking>'];
const CLOSE = ['</think>', '</thinking>'];

/**
 * Some open models write their thinking into the answer, between <think> tags.
 * This pulls it out again, also when the stream cuts a tag in two.
 *
 * Thinking only counts when the answer opens with it. An answer that talks about the tag is left alone.
 */
export class ThinkSplitter {
  #state: 'start' | 'thinking' | 'text' | 'done' = 'start';
  #held = '';
  #lastChar = '';
  #fences = 0;

  *push(piece: string): Generator<StreamEvent> {
    let text = this.#held + piece;
    this.#held = '';

    if (this.#state === 'start') {
      const trimmed = text.trimStart();
      const open = OPEN.find((tag) => trimmed.startsWith(tag));
      if (!trimmed || (!open && OPEN.some((tag) => tag.startsWith(trimmed)))) {
        this.#held = text;
        return;
      }
      this.#state = open ? 'thinking' : 'text';
      if (open) text = trimmed.slice(open.length);
    }

    if (this.#state === 'thinking') {
      const close = firstTag(text, CLOSE);
      if (!close) {
        const keep = partialTagLength(text, CLOSE);
        this.#held = text.slice(text.length - keep);
        text = text.slice(0, text.length - keep);
        if (text) yield { type: 'thinking', text };
        return;
      }
      if (close.at) yield { type: 'thinking', text: text.slice(0, close.at) };
      text = text.slice(close.at + close.tag.length);
      this.#state = 'done';
    }

    if (this.#state === 'text') {
      let from = 0;
      for (let close = firstTag(text, CLOSE); close; close = firstTag(text, CLOSE, from)) {
        if (this.#isOrphanClose(text, close.at)) {
          // Some models leave out the opening tag. Everything so far was thinking.
          if (close.at) yield { type: 'text', text: text.slice(0, close.at) };
          yield { type: 'text-was-thinking' };
          text = text.slice(close.at + close.tag.length);
          this.#state = 'done';
          break;
        }
        from = close.at + close.tag.length;
      }
      if (this.#state === 'text') {
        const keep = Math.min(partialTagLength(text, CLOSE), text.length - from);
        this.#held = text.slice(text.length - keep);
        text = text.slice(0, text.length - keep);
        this.#remember(text);
      }
    }

    if (text) yield { type: 'text', text };
  }

  /** Hands over what was held back in case it was the start of a tag. */
  *end(): Generator<StreamEvent> {
    if (this.#held) yield { type: this.#state === 'thinking' ? 'thinking' : 'text', text: this.#held };
    this.#held = '';
  }

  /** A real closing tag stands at the start of a line and outside code. */
  #isOrphanClose(text: string, at: number): boolean {
    const before = at > 0 ? text[at - 1] : this.#lastChar;
    return before === '\n' && (this.#fences + countFences(text.slice(0, at))) % 2 === 0;
  }

  #remember(text: string): void {
    if (!text) return;
    this.#lastChar = text[text.length - 1]!;
    this.#fences += countFences(text);
  }
}

function countFences(text: string): number {
  return text.split('```').length - 1;
}

function firstTag(text: string, tags: string[], from = 0): { at: number; tag: string } | null {
  let best: { at: number; tag: string } | null = null;
  for (const tag of tags) {
    const at = text.indexOf(tag, from);
    if (at !== -1 && (!best || at < best.at)) best = { at, tag };
  }
  return best;
}

/** How many characters at the end could be the start of a tag. */
function partialTagLength(text: string, tags: string[]): number {
  let longest = 0;
  for (const tag of tags) {
    for (let size = Math.min(tag.length - 1, text.length); size > longest; size--) {
      if (text.endsWith(tag.slice(0, size))) longest = size;
    }
  }
  return longest;
}
