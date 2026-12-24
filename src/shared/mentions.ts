/** Finds @mentions of bots in a message. Used by the server to pick who answers, and by the website to colour them. */

export interface MentionTarget {
  id: string;
  name: string;
}

export interface MentionMatch<T> {
  start: number;
  end: number;
  /** `null` means everyone. */
  target: T | null;
}

const EVERYONE = ['everyone', 'all'];

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
}

/** Matches full names first (longest wins), then a first name when only one bot has it. */
export function findMentions<T extends MentionTarget>(text: string, targets: T[]): MentionMatch<T>[] {
  if (!text.includes('@')) return [];
  const names: { key: string; target: T | null }[] = [];
  const firstNames = new Map<string, T[]>();
  for (const target of targets) {
    const full = target.name.trim().toLowerCase();
    if (!full) continue;
    names.push({ key: full, target });
    const first = full.split(/\s+/)[0]!;
    if (first !== full) firstNames.set(first, [...(firstNames.get(first) ?? []), target]);
  }
  for (const [first, owners] of firstNames) {
    const clash = names.some((n) => n.key === first);
    if (owners.length === 1 && !clash) names.push({ key: first, target: owners[0]! });
  }
  for (const key of EVERYONE) {
    if (!names.some((n) => n.key === key)) names.push({ key, target: null });
  }
  names.sort((a, b) => b.key.length - a.key.length);

  const matches: MentionMatch<T>[] = [];
  const lower = text.toLowerCase();
  // Some letters change length when lower-cased, which would shift every position after them.
  const haystack = lower.length === text.length ? lower : text;
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf('@', from);
    if (at === -1) break;
    from = at + 1;
    // "name@example.com" is an address, not a mention.
    if (at > 0 && isWordChar(text[at - 1])) continue;
    for (const { key, target } of names) {
      const end = at + 1 + key.length;
      if (haystack.startsWith(key, at + 1) && !isWordChar(text[end])) {
        matches.push({ start: at, end, target });
        from = end;
        break;
      }
    }
  }
  return matches;
}

/** The bots a message calls on, in the order they are mentioned. "@everyone" adds all of them. */
export function mentionedTargets<T extends MentionTarget>(text: string, targets: T[]): T[] {
  const found: T[] = [];
  for (const match of findMentions(text, targets)) {
    for (const target of match.target ? [match.target] : targets) {
      if (!found.some((f) => f.id === target.id)) found.push(target);
    }
  }
  return found;
}
