import {
  Ban,
  Check,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  Clock,
  Forward,
  Info,
  Lightbulb,
  MessageSquareDashed,
  Reply,
  RotateCcw,
  Star,
} from 'lucide-react';
import { type CSSProperties, memo, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { AVATAR_COLORS } from '../../shared/text.ts';
import type { Attachment, Bot, ErrorCode, Message, Quote } from '../../shared/types.ts';
import { Avatar } from '../components/ui.tsx';
import { isTouch } from '../lib/device.ts';
import { formatDuration, formatTime, isRightToLeft } from '../lib/format.ts';
import { isOnSelection, useLongPress } from '../lib/longpress.ts';
import type { Outgoing } from '../lib/state.ts';
import { Attachments, KIND_ICONS } from './Attachments.tsx';
import { MarkdownText } from './Markdown.tsx';
import { PlainText } from './PlainText.tsx';

export interface MessageActions {
  menu: (message: Message, at: { x: number; y: number }) => void;
  outgoingMenu: (item: Outgoing, at: { x: number; y: number }) => void;
  reply: (message: Message) => void;
  jump: (messageId: string) => void;
  retry: (message: Message) => void;
  /** Opens the screen where a problem can be solved. */
  fix: (message: Message) => void;
}

interface RowProps {
  message: Message;
  /** First of several in a row from the same author. Shows the name and the little tail. */
  first: boolean;
  bot: Bot | undefined;
  /** Members of the group, or empty in a one-to-one chat. */
  members: Bot[];
  group: boolean;
  actions: MessageActions;
}

export const MessageRow = memo(function MessageRow({ message, first, bot, members, group, actions }: RowProps) {
  const mine = message.role === 'user';
  const waiting = message.status === 'pending';
  const live = waiting || message.status === 'streaming';
  const press = useLongPress((at) => actions.menu(message, at));
  const swipe = useSwipe(() => actions.reply(message));
  const color = (bot?.avatar.color ?? 10) % AVATAR_COLORS;
  const starred = message.starred;
  const time = formatTime(message.createdAt);
  const space = 10 + time.length * 6.5 + (starred ? 15 : 0) + (message.edited ? 38 : 0) + (mine ? 20 : 0);

  return (
    <div className={rowClass(mine, first, message.reaction !== null, group)} data-id={message.id} {...swipe}>
      {group && !mine && <span className="bubble-avatar">{first && <Avatar avatar={bot?.avatar ?? null} size={30} />}</span>}
      <div
        className={isBare(message) ? 'bubble dots-only' : bubbleClass(message.text)}
        style={{ '--meta': `${space}px` } as CSSProperties}
        {...(waiting ? {} : press)}
        onContextMenu={(event) => {
          // With a mouse, someone who points at selected text or at a link expects the browser's own menu.
          const own = isOnSelection(event) || (event.target as HTMLElement).closest('a');
          if (waiting || (own && !isTouch())) return;
          press.onContextMenu(event);
        }}
      >
        {first && <Tail />}
        {group && !mine && first && (
          <div className="author" data-color={color}>
            {message.authorName}
          </div>
        )}
        {message.forwarded && (
          <div className="forwarded">
            <Forward size={13} aria-hidden /> Forwarded
          </div>
        )}
        {message.quote && <QuoteBox quote={message.quote} members={members} onClick={() => actions.jump(message.quote!.messageId)} />}
        {message.attachments.length > 0 && <Attachments files={message.attachments} />}
        {message.thinking && <Thinking text={message.thinking} active={waiting} ms={message.meta.thinkingMs} />}
        {waiting && <Dots name={message.authorName} />}
        {message.text &&
          (mine ? <PlainText text={message.text} bots={members} /> : <MarkdownText text={message.text} live={message.status === 'streaming'} />)}
        <Ending message={message} actions={actions} />
        {!waiting && (
          <span className="meta">
            {starred && <Star size={11} fill="currentColor" aria-label="Starred" />}
            {message.edited && <span>Edited</span>}
            <time dateTime={new Date(message.createdAt).toISOString()}>{time}</time>
            {mine && <Ticks status={message.status} />}
          </span>
        )}
        {!live && (
          <button
            type="button"
            className="bubble-more"
            aria-label="Message options"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              actions.menu(message, { x: box.left, y: box.bottom + 4 });
            }}
          >
            <ChevronDown size={20} aria-hidden />
          </button>
        )}
        {message.reaction && (
          <button type="button" className="reaction" aria-label={`Your reaction: ${message.reaction}`} onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            actions.menu(message, { x: box.left, y: box.bottom + 4 });
          }}>
            {message.reaction}
          </button>
        )}
      </div>
      <span className="swipe-icon" aria-hidden>
        <Reply size={18} />
      </span>
    </div>
  );
});

/** A message of yours that is still on its way. */
export const OutgoingRow = memo(function OutgoingRow({ item, first, members, actions }: { item: Outgoing; first: boolean; members: Bot[]; actions: MessageActions }) {
  const time = formatTime(item.createdAt);
  const press = useLongPress((at) => actions.outgoingMenu(item, at));
  return (
    <div className={rowClass(true, first, false, false)}>
      <div className={bubbleClass(item.text)} style={{ '--meta': `${30 + time.length * 6.5}px` } as CSSProperties} {...press}>
        {first && <Tail />}
        {item.forwardedFrom && (
          <div className="forwarded">
            <Forward size={13} aria-hidden /> Forwarded
          </div>
        )}
        {item.quote && <QuoteBox quote={item.quote} members={members} onClick={() => actions.jump(item.quote!.messageId)} />}
        {item.attachments.length > 0 && <Attachments files={item.attachments} />}
        {item.text && <PlainText text={item.text} bots={members} />}
        {item.error && (
          <button
            type="button"
            className="problem"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              actions.outgoingMenu(item, { x: box.left, y: box.bottom + 4 });
            }}
          >
            <CircleAlert size={16} aria-hidden /> <span>Not sent: {item.error}</span>
          </button>
        )}
        <span className="meta">
          <time>{time}</time>
          {item.error ? <CircleAlert size={14} className="tick-error" aria-label="Not sent" /> : <Clock size={13} aria-label="Sending" />}
        </span>
      </div>
    </div>
  );
});

/** Text that runs from the right needs a line of its own for the time. */
const bubbleClass = (text: string): string => (isRightToLeft(text) ? 'bubble rtl' : 'bubble');

function rowClass(mine: boolean, first: boolean, reaction: boolean, group: boolean): string {
  return `message ${mine ? 'mine' : 'theirs'}${first ? ' first' : ''}${reaction ? ' has-reaction' : ''}${group ? ' in-group' : ''}`;
}

const isBare = (message: Message): boolean => message.status === 'pending' && !message.thinking;

function Tail() {
  return (
    <svg className="tail" width="8" height="13" viewBox="0 0 8 13" aria-hidden>
      <path d="M8 0H1.5C0.2 0 -0.4 1.5 0.5 2.5L8 12.5V0Z" fill="currentColor" />
    </svg>
  );
}

function Ticks({ status }: { status: Message['status'] }) {
  if (status === 'read') return <CheckCheck size={16} className="tick read" aria-label="Read" />;
  if (status === 'delivered') return <CheckCheck size={16} className="tick" aria-label="Delivered" />;
  return <Check size={16} className="tick" aria-label="Sent" />;
}

function Dots({ name }: { name: string }) {
  return (
    <span className="dots" role="status" aria-label={`${name} is typing`}>
      <i />
      <i />
      <i />
    </span>
  );
}

export function QuoteBox({ quote, members, onClick, end }: { quote: Quote; members: Bot[]; onClick?: () => void; end?: ReactNode }) {
  const color = quote.botId ? (members.find((bot) => bot.id === quote.botId)?.avatar.color ?? 9) % AVATAR_COLORS : undefined;
  const Icon = quote.attachment && KIND_ICONS[quote.attachment.kind];
  const picture = quote.attachment?.kind === 'image' ? quote.attachment : null;
  const content = (
    <>
      <span className="quote-main">
        <span className="quote-author">{quote.botId ? quote.authorName : 'You'}</span>
        <span className="quote-text" dir="auto">
          {Icon && <Icon size={14} aria-hidden />}
          {quote.text || (quote.attachment ? nameOf(quote.attachment) : '')}
        </span>
      </span>
      {picture && <img src={`/api/files/${picture.id}`} alt="" />}
      {end}
    </>
  );
  return onClick ? (
    <button type="button" className="quote" data-color={color} onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="quote" data-color={color}>
      {content}
    </div>
  );
}

const nameOf = (file: Attachment): string => (file.kind === 'image' ? 'Photo' : file.name);

function Thinking({ text, active, ms }: { text: string; active: boolean; ms: number | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={active ? 'thinking active' : 'thinking'}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Lightbulb size={15} aria-hidden />
        <span>{active ? 'Thinking…' : ms ? `Thought for ${formatDuration(ms)}` : 'Thoughts'}</span>
        <ChevronDown size={15} className="chevron" aria-hidden />
      </button>
      {open && <MarkdownText text={text} live={active} />}
    </div>
  );
}

const FIXES: Partial<Record<ErrorCode, string>> = {
  no_provider: 'Choose a model',
  no_model: 'Choose a model',
  not_found: 'Choose a model',
  auth: 'Check the key',
  billing: 'Open the service',
};

/** How a reply ended, when it wasn't the normal way. */
function Ending({ message, actions }: { message: Message; actions: MessageActions }) {
  const { error, status, meta } = message;
  const stopped = status === 'stopped' || status === 'interrupted';
  if (!error && !stopped && !meta.notice) return null;
  const fix = error && FIXES[error.code];
  return (
    <div className="ending">
      {meta.notice && (
        <p className="notice">
          <Info size={14} aria-hidden /> <span>{meta.notice}</span>
        </p>
      )}
      {stopped && (
        <p className="notice">
          <Ban size={14} aria-hidden />
          <span>{status === 'stopped' ? 'You stopped this reply.' : 'This reply was interrupted when the app restarted.'}</span>
        </p>
      )}
      {error && (
        <div className="problem">
          <CircleAlert size={16} aria-hidden />
          <div>
            <p>{error.message}</p>
            {error.detail && <p className="problem-detail">{error.detail}</p>}
          </div>
        </div>
      )}
      {(error || stopped) && message.role === 'bot' && (
        <div className="ending-buttons">
          {fix && (
            <button type="button" onClick={() => actions.fix(message)}>
              {fix}
            </button>
          )}
          <button type="button" onClick={() => actions.retry(message)}>
            <RotateCcw size={14} aria-hidden /> Try again
          </button>
        </div>
      )}
    </div>
  );
}

/** Swiping a message to the right answers it, like in every messenger. */
function useSwipe(onReply: () => void) {
  const state = useRef<{ x: number; y: number; on: boolean; far: boolean } | null>(null);
  const finish = (event: PointerEvent<HTMLDivElement>, done: boolean): void => {
    const swipe = state.current;
    state.current = null;
    if (!swipe?.on) return;
    const row = event.currentTarget;
    row.classList.remove('swiping', 'far');
    row.style.removeProperty('--swipe');
    if (done && swipe.far) onReply();
  };
  return {
    onPointerDown: (event: PointerEvent<HTMLDivElement>): void => {
      state.current = null;
      if (event.pointerType === 'mouse' || !event.isPrimary) return;
      // Wide tables and code scroll sideways. The screen's edge belongs to "back" on an iPhone.
      if (event.clientX < 28 || (event.target as HTMLElement).closest('pre, .table-scroll, .katex-display')) return;
      state.current = { x: event.clientX, y: event.clientY, on: false, far: false };
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>): void => {
      const swipe = state.current;
      if (!swipe) return;
      const dx = event.clientX - swipe.x;
      const dy = Math.abs(event.clientY - swipe.y);
      if (!swipe.on) {
        if (dy > 12 || dx < -12) state.current = null;
        if (dx < 14 || dx < dy * 2) return;
        swipe.on = true;
        event.currentTarget.classList.add('swiping');
      }
      const distance = Math.max(0, Math.min(72, (dx - 14) * 0.7));
      swipe.far = distance > 44;
      event.currentTarget.classList.toggle('far', swipe.far);
      event.currentTarget.style.setProperty('--swipe', `${distance}px`);
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>): void => finish(event, true),
    onPointerCancel: (event: PointerEvent<HTMLDivElement>): void => finish(event, false),
  };
}

export function EventLine({ message, names }: { message: Message; names: string }) {
  if (message.event === 'topic') {
    return (
      <div className="event topic" data-id={message.id}>
        <span>
          <MessageSquareDashed size={14} aria-hidden /> New topic. {names} can’t see the messages above.
        </span>
      </div>
    );
  }
  return (
    <div className="event" data-id={message.id}>
      <span>{message.text}</span>
    </div>
  );
}
