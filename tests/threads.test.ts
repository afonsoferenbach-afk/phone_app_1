import { describe, expect, it } from 'vitest';
import type { Message } from '../src/shared/types.ts';
import { addNewer, addOlder, addPiece, removeMessages, replaceWith, type Thread, upsert } from '../src/web/lib/threads.ts';

const message = (seq: number, rev = 1, extra: Partial<Message> = {}): Message =>
  ({ id: `m${seq}`, chatId: 'c', seq, rev, text: `Text ${seq}`, thinking: '', ...extra }) as Message;

const thread = (seqs: number[], extra: Partial<Thread> = {}): Thread => ({
  messages: seqs.map((seq) => message(seq)),
  hasOlder: false,
  hasNewer: false,
  ...extra,
});

const seqs = (t: Thread): number[] => t.messages.map((m) => m.seq);

const piece = (seq: number, rev: number, textAt: number, text: string) =>
  ({ type: 'delta', chatId: 'c', messageId: `m${seq}`, rev, textAt, text, thinkingAt: 0, thinking: '' }) as const;

describe('messages of a chat on one device', () => {
  it('adds new messages in order and replaces older versions', () => {
    let t = thread([1, 2, 4]);
    t = upsert(t, message(5));
    t = upsert(t, message(3));
    expect(seqs(t)).toEqual([1, 2, 3, 4, 5]);
    t = upsert(t, message(3, 5, { text: 'New' }));
    t = upsert(t, message(3, 4, { text: 'Late and old' }));
    expect(t.messages[2]!.text).toBe('New');
    expect(upsert(t, message(3, 5))).toBe(t);
  });

  it('leaves out messages that don’t connect to what is loaded', () => {
    expect(seqs(upsert(thread([5, 6], { hasNewer: true }), message(20)))).toEqual([5, 6]);
    expect(seqs(upsert(thread([5, 6], { hasOlder: true }), message(1)))).toEqual([5, 6]);
    expect(seqs(upsert(thread([]), message(1)))).toEqual([1]);
  });

  it('adds pieces only where they belong', () => {
    let t: Thread | null = thread([1]);
    t = addPiece(t, piece(1, 2, 6, ' and'))!;
    t = addPiece(t, piece(1, 3, 10, ' more'))!;
    expect(t.messages[0]).toMatchObject({ text: 'Text 1 and more', rev: 3 });
    expect(addPiece(t, piece(1, 3, 10, ' more'))).toBe(t);
    expect(addPiece(t, piece(9, 9, 0, 'x'))).toBe(t);
    expect(addPiece(t, piece(1, 5, 99, '!'))).toBeNull();
  });

  it('keeps what arrived while a page was loading', () => {
    const before = thread([1, 2, 3]);
    let now = upsert(before, message(4));
    now = upsert(now, message(2, 9, { text: 'Live' }));
    const page = { ...thread([1, 2, 3]), messages: [message(1), message(2, 5, { text: 'Page' }), message(3)] };
    const next = replaceWith(before, now, page);
    expect(seqs(next)).toEqual([1, 2, 3, 4]);
    expect(next.messages[1]!.text).toBe('Live');
  });

  it('forgets messages that were deleted while the device was offline', () => {
    const before = thread([1, 2, 3]);
    expect(seqs(replaceWith(before, before, thread([1])))).toEqual([1]);
    expect(seqs(replaceWith(before, before, thread([])))).toEqual([]);
    expect(seqs(replaceWith(undefined, undefined, thread([1])))).toEqual([1]);
  });

  it('joins pages without doubles', () => {
    const middle = thread([5, 6], { hasOlder: true, hasNewer: true });
    const older = addOlder(middle, thread([3, 4, 5], { hasOlder: true }));
    expect(seqs(older)).toEqual([3, 4, 5, 6]);
    expect(older).toMatchObject({ hasOlder: true, hasNewer: true });
    const all = addNewer(older, thread([6, 7]));
    expect(seqs(all)).toEqual([3, 4, 5, 6, 7]);
    expect(all.hasNewer).toBe(false);
    expect(seqs(removeMessages(all, ['m4', 'm7']))).toEqual([3, 5, 6]);
  });
});
