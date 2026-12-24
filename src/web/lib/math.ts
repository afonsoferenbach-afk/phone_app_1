/**
 * Models write formulas in several ways: $…$, $$…$$, \(…\) and \[…\]. This turns all of them into $$…$$, the one form
 * the Markdown reader accepts, without touching prices like "$5 to $10" or anything inside code.
 */

/** Code blocks and inline code, which must stay as they are. */
const CODE = /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[`~]*[ \t]*(?=\n|$)|$)|(`+)(?!`)[\s\S]*?[^`]\3(?!`)/g;

export function hasMath(text: string): boolean {
  return /\$|\\\(|\\\[/.test(text) && prepareMath(text) !== null;
}

/** Returns the text with every formula written as $$…$$, or `null` when there is none. */
export function prepareMath(text: string): string | null {
  let found = false;
  const convert = (part: string): string =>
    part
      .replace(/[ \t]*\\\[([\s\S]+?)\\\]/g, (_all, body: string, at: number, whole: string) => {
        found = true;
        const indent = indentAt(whole, at);
        const lines = body.trim().split('\n').map((line) => indent + line.trim());
        return `\n${indent}$$\n${lines.join('\n')}\n${indent}$$\n${indent}`;
      })
      .replace(/\\\(([\s\S]+?)\\\)/g, (all, body: string) => {
        if (/\n\s*\n/.test(body)) return all;
        found = true;
        return `$$${body.trim().replace(/\s*\n\s*/g, ' ')}$$`;
      })
      .replace(/(\$\$)([\s\S]+?)\$\$|(?<![\\$\w])\$(?![\s$])((?:\\.|[^\\$\n])*?[^\s\\$]|(?:\\.|[^\\$\n])*?\\[^\s])\$(?![\d$])/g, (all, double: string | undefined, block: string | undefined, inline: string | undefined) => {
        if (double) {
          if (!block?.trim()) return all;
          found = true;
          // On lines of its own it is a large formula, otherwise it stays in the sentence.
          return all;
        }
        if (!inline || !looksLikeMath(inline)) return all;
        found = true;
        return `$$${inline}$$`;
      });

  let result = '';
  let from = 0;
  for (const match of text.matchAll(CODE)) {
    result += convert(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  result += convert(text.slice(from));
  return found ? result : null;
}

/** How far a new line has to be moved in to stay inside the list item it belongs to. */
function indentAt(text: string, at: number): string {
  const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  const marker = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?/.exec(line)![0];
  const own = /^[ \t]*/.exec(text.slice(at))![0];
  return line.trim() ? marker.replace(/\S/g, ' ') : line + own;
}

/** "$5 and get $" is money. "$x$", "$n+1$" and "$\alpha$" are formulas. */
function looksLikeMath(body: string): boolean {
  if (/[\\^_={}<>|]/.test(body)) return true;
  // A word or two in between two prices is a sentence, not a formula.
  if (/[\p{L}]{4,}/u.test(body) || /\p{L}+\s+\p{L}+/u.test(body)) return false;
  if (/^\d[\d.,]*\s*(?:[a-z%]*|\p{L}+)$/iu.test(body)) return /^\d+$/.test(body) || /^\d*[a-z]$/i.test(body);
  return true;
}
