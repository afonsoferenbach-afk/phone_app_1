import { memo, type ReactNode } from 'react';
import { findMentions } from '../../shared/mentions.ts';
import type { Bot } from '../../shared/types.ts';
import { CodeBlock } from './CodeBlock.tsx';

const FENCE = /(?:^|\n)```([^\n`]*)\n([\s\S]*?)(?:\n```(?=\n|$)|$)/g;
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"“”]+/gi;

/** Closing brackets and full stops behind an address belong to the sentence, not to the address. */
export function trimLink(link: string): string {
  let end = link.length;
  while (end > 0) {
    const last = link[end - 1]!;
    if (/[.,!?;:'’…*_~]/.test(last)) end--;
    else if (last === ')' && link.slice(0, end).split(')').length > link.slice(0, end).split('(').length) end--;
    else if (last === ']' && link.slice(0, end).split(']').length > link.slice(0, end).split('[').length) end--;
    else break;
  }
  return link.slice(0, end);
}

function inline(text: string, bots: Bot[], key: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let count = 0;
  const words = (part: string): void => {
    let from = 0;
    for (const mention of bots.length ? findMentions(part, bots) : []) {
      nodes.push(part.slice(from, mention.start));
      nodes.push(
        <span key={`${key}-${count++}`} className="mention">
          {part.slice(mention.start, mention.end)}
        </span>,
      );
      from = mention.end;
    }
    nodes.push(part.slice(from));
  };
  const links = (part: string): void => {
    let from = 0;
    for (const match of part.matchAll(LINK)) {
      const link = trimLink(match[0]);
      if (!/[\w)]\.\w|localhost|\/\/[\w[]/.test(link)) continue;
      words(part.slice(from, match.index));
      nodes.push(
        <a key={`${key}-${count++}`} href={/^www\./i.test(link) ? `https://${link}` : link} target="_blank" rel="noopener noreferrer">
          {link}
        </a>,
      );
      from = match.index + link.length;
    }
    words(part.slice(from));
  };
  let from = 0;
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    links(text.slice(from, match.index));
    nodes.push(<code key={`${key}-${count++}`}>{match[1]}</code>);
    from = match.index + match[0].length;
  }
  links(text.slice(from));
  return nodes;
}

/** One to three emoji on their own are shown large. */
export function isBigEmoji(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 40 || /[\d#*]/.test(trimmed)) return false;
  if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\s)+$/u.test(trimmed)) return false;
  const symbols = trimmed.replace(/\s/g, '');
  const count =
    typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter().segment(symbols)].length : [...symbols.replace(/[\uFE0F\u200D]/g, '')].length;
  return count <= 3;
}

/** Your own messages: exactly as typed, with working links, mentions and code. `bots` are the members of a group. */
export const PlainText = memo(function PlainText({ text, bots }: { text: string; bots: Bot[] }) {
  if (isBigEmoji(text)) return <div className="plain big-emoji">{text.trim()}</div>;
  const blocks: ReactNode[] = [];
  let from = 0;
  let index = 0;
  const words = (part: string): void => {
    if (part.trim()) blocks.push(<p key={index++}>{inline(part, bots, `p${index}`)}</p>);
  };
  for (const match of text.matchAll(FENCE)) {
    words(text.slice(from, match.index));
    blocks.push(<CodeBlock key={index++} language={match[1]!.trim()} code={match[2]!} />);
    from = match.index + match[0].length;
  }
  words(text.slice(from).replace(/^\n+/, ''));
  return (
    <div className="plain" dir="auto">
      {blocks}
    </div>
  );
});
