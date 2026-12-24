import { ArrowDown } from 'lucide-react';
import {
  Fragment,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { plainPreview } from '../../shared/text.ts';
import type { Bot, Chat, Message } from '../../shared/types.ts';
import { Spinner } from '../components/ui.tsx';
import { loadAround, loadNewer, loadOlder, onTarget, openThread, takeTarget } from '../lib/actions.ts';
import { formatDay, plural } from '../lib/format.ts';
import { toast } from '../lib/overlays.ts';
import type { Outgoing } from '../lib/state.ts';
import type { Thread } from '../lib/threads.ts';
import { EventLine, type MessageActions, MessageRow, OutgoingRow } from './Bubble.tsx';

/** This close to the end counts as being at the end. */
const NEAR = 48;
const NOTHING: Bot[] = [];
const isLive = (message: Message): boolean => message.status === 'pending' || message.status === 'streaming';

export interface ListHandle {
  toBottom: (smooth?: boolean) => void;
  show: (messageId: string) => void;
}

interface Props {
  ref: Ref<ListHandle>;
  chat: Chat;
  thread: Thread;
  outgoing: Outgoing[];
  bots: Record<string, Bot>;
  members: Bot[];
  /** How far this chat had been read when it was opened. */
  readSeq: number;
  actions: MessageActions;
  intro: ReactNode;
}

export function MessageList({ ref, chat, thread, outgoing, bots, members, readSeq, actions, intro }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  /** Keep the newest message in view. */
  const stick = useRef(true);
  /** The reply that is being written. Its first line isn't scrolled out of view, so you can read along from the start. */
  const readingFrom = useRef<string | null>(null);
  const started = useRef(false);
  const before = useRef({ first: '', last: 0, live: '', own: '', hasNewer: false, height: 0, view: 0 });
  const floating = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const group = chat.kind === 'group';
  const { messages } = thread;
  /** Replies that were waiting for you when you opened the chat. They get a line above them until you answer. */
  const [unread, setUnread] = useState(
    () => new Set(messages.filter((message) => readSeq > 0 && message.seq > readSeq && message.role === 'bot' && !isLive(message)).map((message) => message.id)),
  );

  const elementOf = (id: string): HTMLElement | null =>
    content.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;

  /** Scrolls down to the newest text, unless that would push the start of an unread reply out of view. */
  const settle = useCallback((): void => {
    const list = scroller.current;
    if (!list || !stick.current) return;
    const bottom = list.scrollHeight - list.clientHeight;
    const reply = readingFrom.current ? elementOf(readingFrom.current) : null;
    const limit = reply ? Math.max(0, reply.offsetTop - 12) : Infinity;
    const target = list.scrollTop <= limit + 1 ? Math.min(bottom, limit) : bottom;
    if (Math.abs(list.scrollTop - target) > 0.5) list.scrollTop = target;
  }, []);

  /** Notes where you are, for the round button and for the next change. Returns the distance to the end. */
  const measure = useCallback((): number => {
    const list = scroller.current;
    if (!list) return 0;
    const left = list.scrollHeight - list.clientHeight - list.scrollTop;
    stick.current = left < NEAR && !thread.hasNewer;
    if (stick.current) setUnseen(0);
    setAway(thread.hasNewer || left > 240);
    return left;
  }, [thread.hasNewer]);

  const toBottom = useCallback(
    (smooth = false): void => {
      const go = (): void => {
        const list = scroller.current;
        if (!list) return;
        readingFrom.current = null;
        stick.current = true;
        list.scrollTo({ top: list.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
      };
      if (thread.hasNewer) void openThread(chat.id).then(() => requestAnimationFrame(go));
      else go();
    },
    [chat.id, thread.hasNewer],
  );

  const flash = (element: HTMLElement): void => {
    const list = scroller.current;
    if (!list) return;
    const space = list.clientHeight - element.offsetHeight;
    stick.current = false;
    list.scrollTop = element.offsetTop - Math.max(16, space / 2);
    element.classList.remove('flash');
    // Starting an animation again needs a moment without it.
    void element.offsetWidth;
    element.classList.add('flash');
  };

  const show = useCallback(
    async (messageId: string): Promise<void> => {
      const known = elementOf(messageId);
      if (known) return flash(known);
      try {
        await loadAround(chat.id, messageId);
        requestAnimationFrame(() => {
          const found = elementOf(messageId);
          if (found) flash(found);
        });
      } catch {
        toast('That message is gone.');
      }
    },
    [chat.id],
  );

  useImperativeHandle(ref, () => ({ toBottom, show: (id) => void show(id) }), [toBottom, show]);

  // ---- After every change ---------------------------------------------------------------------

  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const old = before.current;
    const first = messages[0]?.id ?? '';
    const last = messages.at(-1)?.seq ?? 0;
    const live = messages.find(isLive)?.id ?? '';
    const own = messages.findLast((message) => message.role === 'user')?.id ?? '';

    if (!started.current) {
      started.current = true;
      const target = takeTarget(chat.id);
      const line = content.current?.querySelector<HTMLElement>('.unread-line');
      if (target) void show(target);
      else if (line) {
        const top = line.offsetTop - list.clientHeight * 0.2;
        list.scrollTop = top;
        stick.current = list.scrollHeight - list.clientHeight - top < NEAR;
      } else list.scrollTop = list.scrollHeight;
    } else if (first !== old.first && old.first && elementOf(old.first)) {
      // Older messages were added above. Stay where you were.
      list.scrollTop += list.scrollHeight - old.height;
    } else {
      if (own !== old.own) readingFrom.current = null;
      if (live !== old.live && live && stick.current) readingFrom.current ??= live;
      const arrived = old.hasNewer ? 0 : messages.filter((message) => message.seq > old.last && message.role === 'bot').length;
      if (arrived && !stick.current) setUnseen((count) => count + arrived);
      settle();
    }
    measure();
    before.current = { first, last, live, own, hasNewer: thread.hasNewer, height: list.scrollHeight, view: list.clientHeight };
  });

  // Pictures that finish loading, the keyboard, and a growing text box all change the space.
  useEffect(() => {
    const list = scroller.current;
    const inner = content.current;
    if (!list || !inner) return;
    const observer = new ResizeObserver(() => {
      const old = before.current;
      const lost = old.view - list.clientHeight;
      before.current = { ...old, height: list.scrollHeight, view: list.clientHeight };
      if (stick.current) settle();
      else if (lost) list.scrollTop += lost;
      measure();
    });
    observer.observe(list);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [settle, measure]);

  /** Shows the day at the top while a person scrolls, not when the list follows a new reply. */
  const byHand = useRef<ReturnType<typeof setTimeout>>(undefined);
  const touched = (): void => {
    clearTimeout(byHand.current);
    byHand.current = setTimeout(() => {
      byHand.current = undefined;
      floating.current?.classList.remove('on');
    }, 1200);
  };
  useEffect(() => () => clearTimeout(byHand.current), []);
  const showDay = (list: HTMLElement): void => {
    const chip = floating.current;
    if (!chip || byHand.current === undefined) return;
    if (!stick.current) touched();
    let label = '';
    let near = false;
    for (const day of content.current?.querySelectorAll<HTMLElement>('.day') ?? []) {
      const top = day.offsetTop - list.scrollTop;
      if (top > -30 && top < 44) near = true;
      if (top <= 0) label = day.textContent ?? '';
    }
    if (label) chip.firstElementChild!.textContent = label;
    chip.classList.toggle('on', label !== '' && !near);
  };

  const onScroll = (): void => {
    const list = scroller.current;
    if (!list) return;
    showDay(list);
    const left = measure();
    if (list.scrollTop < 900 && thread.hasOlder) void loadOlder(chat.id);
    if (left < 900 && thread.hasNewer) void loadNewer(chat.id);
  };

  // A short page doesn't fill the screen, and then nobody can scroll to load more.
  useEffect(() => {
    const list = scroller.current;
    if (list && thread.hasOlder && list.scrollHeight < list.clientHeight + 900) void loadOlder(chat.id);
  }, [chat.id, thread]);

  // Another screen may ask for a message in this chat while it's already open.
  useEffect(
    () =>
      onTarget(() => {
        const target = takeTarget(chat.id);
        if (target) void show(target);
      }),
    [chat.id, show],
  );

  // Your own message always scrolls down to itself.
  const newestOwn = outgoing.at(-1)?.clientId;
  useEffect(() => {
    if (!newestOwn) return;
    setUnread(new Set());
    toBottom();
    // Only when there is a new one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newestOwn]);

  // ---- What is shown ----------------------------------------------------------------------------

  const names = group ? 'They' : (members[0]?.name ?? 'This contact');
  const rows = useMemo(() => {
    const result: ReactNode[] = [];
    let day = '';
    let author = '';
    let lineShown = false;
    for (const message of messages) {
      const nextDay = formatDay(message.createdAt);
      if (nextDay !== day) {
        result.push(<DayLine key={`day-${message.id}`} day={nextDay} />);
        day = nextDay;
        author = '';
      }
      if (!lineShown && unread.has(message.id)) {
        lineShown = true;
        author = '';
        result.push(
          <div key="unread" className="unread-line">
            <span>{plural(unread.size, 'unread message')}</span>
          </div>,
        );
      }
      if (message.role === 'event') {
        author = '';
        result.push(<EventLine key={message.id} message={message} names={names} />);
        continue;
      }
      const from = message.role === 'user' ? 'me' : (message.botId ?? message.authorName);
      result.push(
        <MessageRow
          key={message.clientId ?? message.id}
          message={message}
          first={from !== author}
          bot={message.botId ? bots[message.botId] : undefined}
          members={group ? members : NOTHING}
          group={group}
          actions={actions}
        />,
      );
      author = from;
    }
    return { rows: result, author, day };
  }, [messages, unread, bots, members, group, names, actions]);

  const spoken = useFinishedAnswer(messages);
  let previous = rows.author;
  let day = rows.day;
  return (
    <div className="messages-frame">
      <div className="sr-only" role="status">
        {spoken}
      </div>
      <div className="day floating-day" ref={floating} aria-hidden>
        <span />
      </div>
      <div
        className="messages"
        ref={scroller}
        tabIndex={-1}
        onScroll={onScroll}
        onWheel={touched}
        onTouchMove={touched}
        onPointerDown={(event) => event.target === event.currentTarget && touched()}
        onKeyDown={touched}
      >
        <div className="messages-inner" ref={content}>
          {thread.hasOlder ? (
            <div className="older">
              <Spinner size={22} />
            </div>
          ) : (
            intro
          )}
          {rows.rows}
          {outgoing.map((item) => {
            const nextDay = formatDay(item.createdAt);
            const newDay = nextDay !== day;
            const first = previous !== 'me' || newDay;
            previous = 'me';
            day = nextDay;
            return (
              <Fragment key={item.clientId}>
                {newDay && <DayLine day={nextDay} />}
                <OutgoingRow item={item} first={first} members={group ? members : NOTHING} actions={actions} />
              </Fragment>
            );
          })}
        </div>
      </div>
      {away && (
        <button type="button" className="to-bottom" aria-label="Go to the newest message" onClick={() => toBottom(true)}>
          <ArrowDown size={22} aria-hidden />
          {unseen > 0 && <span className="badge">{unseen}</span>}
        </button>
      )}
    </div>
  );
}

/** The latest answer, for screen readers. They only get it once it's finished, because pieces of it would interrupt each other. */
function useFinishedAnswer(messages: Message[]): string {
  const [answer, setAnswer] = useState('');
  const unfinished = useRef(new Set<string>());
  useEffect(() => {
    for (const message of messages) {
      if (isLive(message)) unfinished.current.add(message.id);
      else if (unfinished.current.delete(message.id)) setAnswer(`${message.authorName}: ${plainPreview(message.text, 2000) || (message.error?.message ?? '')}`);
    }
  }, [messages]);
  return answer;
}

function DayLine({ day }: { day: string }) {
  return (
    <div className="day">
      <span>{day}</span>
    </div>
  );
}
