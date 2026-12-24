import { Archive, BellOff, EllipsisVertical, MessageCircleOff, MessageSquarePlus, MessageSquareText, Pin, SearchX, Share } from 'lucide-react';
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { APP_NAME } from '../../shared/brand.ts';
import { foldText } from '../../shared/text.ts';
import type { Bot, Chat, SearchHit } from '../../shared/types.ts';
import { chatMenu } from '../components/chat-menu.ts';
import { Avatar, Button, Empty, IconButton, Panel, Row, Spinner } from '../components/ui.tsx';
import { jumpTo, openChatWith } from '../lib/actions.ts';
import { api, errorText } from '../lib/api.ts';
import { isIos, isStandalone, isTouch, PHONE, useMedia } from '../lib/device.ts';
import { KIND_ICONS } from '../chat/Attachments.tsx';
import { chatName, FILE_WORDS, formatWhen, previewText } from '../lib/format.ts';
import { useLongPress } from '../lib/longpress.ts';
import { openMenu } from '../lib/overlays.ts';
import { readJson, writeJson } from '../lib/preferences.ts';
import { navigate, useRoute } from '../lib/router.ts';
import { useApp } from '../lib/state.ts';
import { SearchField } from './ModelList.tsx';
import { FirstSteps } from './FirstSteps.tsx';

type Filter = 'all' | 'unread' | 'groups';

export const isUnread = (chat: Chat): boolean => chat.unread > 0 || chat.markedUnread;

/** Pinned chats first, then the ones with the newest messages. */
export function sortChats(chats: Chat[]): Chat[] {
  return chats.sort((a, b) => {
    if (a.pinnedAt && b.pinnedAt) return b.pinnedAt - a.pinnedAt;
    if (a.pinnedAt || b.pinnedAt) return a.pinnedAt ? -1 : 1;
    return b.activityAt - a.activityAt;
  });
}

export function ChatsPanel({ archived = false }: { archived?: boolean }) {
  const chats = useApp((state) => state.chats);
  const bots = useApp((state) => state.bots);
  const hasServices = useApp((state) => Object.keys(state.providers).length > 0);
  const phone = useMedia(PHONE);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const searching = query.trim() !== '';

  const { shown, inArchive, archivedUnread } = useMemo(() => {
    const all = Object.values(chats);
    const wanted = archived ? all.filter((chat) => chat.archived) : all.filter((chat) => !chat.archived);
    return {
      shown: sortChats(wanted.filter((chat) => (filter === 'unread' ? isUnread(chat) : filter === 'groups' ? chat.kind === 'group' : true))),
      inArchive: all.filter((chat) => chat.archived).length,
      archivedUnread: all.filter((chat) => chat.archived && isUnread(chat)).length,
    };
  }, [chats, archived, filter]);

  const more = (
    <>
      <IconButton icon={MessageSquarePlus} label="New chat" onClick={() => navigate({ panel: 'contacts' })} />
      <IconButton
        icon={EllipsisVertical}
        label="More"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          openMenu(
            [
              { label: 'New group', onSelect: () => navigate({ panel: 'new-group' }) },
              { label: 'New contact', onSelect: () => navigate({ panel: 'new-contact' }) },
              { label: 'Starred messages', onSelect: () => navigate({ panel: 'starred' }) },
              { label: 'Linked devices', onSelect: () => navigate({ panel: 'devices' }) },
              { label: 'Settings', onSelect: () => navigate({ panel: 'settings' }) },
            ],
            { x: box.right - 220, y: box.bottom + 4 },
          );
        }}
      />
    </>
  );

  if (archived) {
    return (
      <Panel title="Archived" back={{ panel: null }}>
        {shown.length ? <ChatRows chats={shown} bots={bots} /> : <Empty icon={Archive} title="No archived chats">Archived chats stay here, out of the way, and keep working.</Empty>}
      </Panel>
    );
  }

  return (
    <Panel title={phone ? 'Chats' : APP_NAME} className="chats-panel" actions={more}>
      <SearchField value={query} onChange={setQuery} label="Search chats and messages" />
      {searching ? (
        <SearchResults query={query.trim()} chats={chats} bots={bots} />
      ) : (
        <>
          <InstallTip />
          {Object.keys(chats).length > 0 && (
            <div className="chips" role="group" aria-label="Filter chats">
              {(['all', 'unread', 'groups'] as const).map((value) => (
                <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                  {{ all: 'All', unread: 'Unread', groups: 'Groups' }[value]}
                </button>
              ))}
            </div>
          )}
          {filter === 'all' && inArchive > 0 && (
            <Row
              icon={Archive}
              title="Archived"
              end={archivedUnread > 0 ? <span className="count">{archivedUnread}</span> : inArchive}
              onClick={() => navigate({ panel: 'archived' })}
            />
          )}
          <ChatRows chats={shown} bots={bots} />
          {!shown.length &&
            (filter === 'unread' ? (
              <Empty icon={MessageCircleOff} title="No unread chats">
                <Button kind="quiet" onClick={() => setFilter('all')}>
                  Show all chats
                </Button>
              </Empty>
            ) : filter === 'groups' ? (
              <Empty icon={MessageCircleOff} title="No groups yet">
                <p>Put several AIs in one chat and let them answer together.</p>
                <Button onClick={() => navigate({ panel: 'new-group' })}>New group</Button>
              </Empty>
            ) : inArchive > 0 ? null : phone ? (
              <FirstSteps hasServices={hasServices} />
            ) : (
              <Empty icon={MessageSquareText} title="No chats yet">
                Your chats will show up here.
              </Empty>
            ))}
        </>
      )}
    </Panel>
  );
}

function ChatRows({ chats, bots }: { chats: Chat[]; bots: Record<string, Bot> }) {
  const { chat: open } = useRoute();
  return (
    <div className="chat-rows">
      {chats.map((chat) => (
        <ChatRow key={chat.id} chat={chat} bots={bots} current={chat.id === open} />
      ))}
    </div>
  );
}

const ChatRow = memo(function ChatRow({ chat, bots, current }: { chat: Chat; bots: Record<string, Bot>; current: boolean }) {
  const draft = useApp((state) => state.drafts[chat.id]);
  const waiting = useApp((state) => state.outbox.findLast((item) => item.chatId === chat.id));
  const press = useLongPress((at) => openMenu(chatMenu(chat, false), at));
  const last = chat.lastMessage;
  // The chat you are reading is about to be marked as read, so a number would only flash up.
  const unread = isUnread(chat) && !(current && document.hasFocus());
  const Icon = last?.attachment && !last.text ? KIND_ICONS[last.attachment] : null;

  let line: ReactNode;
  if (chat.typing.length) {
    line = <span className="typing">{chat.kind === 'group' ? `${bots[chat.typing[0]!]?.name ?? 'Someone'} is typing…` : 'typing…'}</span>;
  } else if (draft && !current) {
    line = (
      <>
        <span className="draft">Draft: </span>
        {draft.slice(0, 200)}
      </>
    );
  } else if (waiting) {
    const file = waiting.attachments[0];
    line = `${waiting.error ? 'Not sent' : 'Sending'}: ${waiting.text.slice(0, 200) || (file ? FILE_WORDS[file.kind] : '')}`;
  } else if (last) {
    const who = last.role === 'user' ? 'You: ' : chat.kind === 'group' && last.role === 'bot' ? `${last.authorName}: ` : '';
    line = (
      <>
        {who}
        {Icon && <Icon size={15} aria-hidden />}
        {last.status === 'error' && !last.text ? <span className="problem-text">{previewText(last)}</span> : previewText(last)}
      </>
    );
  } else {
    const members = chat.botIds.map((id) => bots[id]).filter((bot) => bot !== undefined);
    line = chat.kind === 'group' ? chat.description || members.map((bot) => bot.name).join(', ') : members[0]?.about || members[0]?.modelInfo?.name || members[0]?.model;
  }

  return (
    <button
      type="button"
      className={`chat-row${current ? ' current' : ''}${unread ? ' unread' : ''}`}
      aria-current={current ? 'page' : undefined}
      onClick={() => {
        if (current && !isTouch()) document.querySelector<HTMLElement>('.composer textarea')?.focus();
        navigate({ chat: chat.id, side: null });
      }}
      {...press}
    >
      <Avatar avatar={chat.kind === 'group' ? chat.avatar : (bots[chat.botIds[0] ?? '']?.avatar ?? null)} size={49} />
      <span className="chat-row-main">
        <span className="chat-row-top">
          <span className="chat-row-name">{chatName(chat, bots)}</span>
          {last && <time>{formatWhen(last.createdAt)}</time>}
        </span>
        <span className="chat-row-bottom">
          <span className="chat-row-text" dir="auto">
            {line}
          </span>
          {chat.muted && <BellOff size={16} aria-label="Muted" />}
          {chat.pinnedAt && <Pin size={16} aria-label="Pinned" />}
          {unread && <span className="count" aria-label={chat.unread ? `${chat.unread} unread` : 'Marked as unread'}>{chat.unread || ''}</span>}
        </span>
      </span>
    </button>
  );
});

/** Shows the searched words in bold. */
export function Marked({ text, query }: { text: string; query: string }) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  if (lower.length !== text.length || !words.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let from = 0;
  while (from < text.length) {
    let at = -1;
    let length = 0;
    for (const word of words) {
      const found = lower.indexOf(word, from);
      if (found !== -1 && (at === -1 || found < at)) [at, length] = [found, word.length];
    }
    if (at === -1) break;
    parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + length)}</mark>);
    from = at + length;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

/** Looks messages up on the server a moment after you stop typing. */
export function useMessageSearch(query: string, chatId?: string): { hits: SearchHit[] | null; error: string | null } {
  const [result, setResult] = useState<{ key: string; hits: SearchHit[] | null; error: string | null }>({ key: '', hits: null, error: null });
  const key = `${chatId ?? ''} ${query}`;
  useEffect(() => {
    if (query.length < 2) return;
    const cancel = new AbortController();
    const timer = setTimeout(async () => {
      const parameters = new URLSearchParams({ q: query, ...(chatId ? { chat: chatId } : {}) });
      try {
        setResult({ key, hits: await api<SearchHit[]>('GET', `/search?${parameters}`, undefined, cancel.signal), error: null });
      } catch (error) {
        if (!cancel.signal.aborted) setResult({ key, hits: null, error: errorText(error) });
      }
    }, 220);
    return () => {
      clearTimeout(timer);
      cancel.abort();
    };
  }, [key, query, chatId]);
  return query.length < 2 ? { hits: [], error: null } : result.key === key ? result : { hits: null, error: null };
}

function SearchResults({ query, chats, bots }: { query: string; chats: Record<string, Chat>; bots: Record<string, Bot> }) {
  const wanted = foldText(query);
  const { hits, error } = useMessageSearch(query);
  const found = sortChats(Object.values(chats).filter((chat) => foldText(chatName(chat, bots)).includes(wanted)));
  const withChat = new Set(Object.values(chats).filter((chat) => chat.kind === 'direct').map((chat) => chat.botIds[0]));
  const contacts = Object.values(bots).filter((bot) => !withChat.has(bot.id) && foldText(bot.name).includes(wanted));
  const nothing = !found.length && !contacts.length && hits !== null && !hits.length;
  return (
    <>
      {found.length > 0 && (
        <>
          <h2 className="list-title">Chats</h2>
          <ChatRows chats={found} bots={bots} />
        </>
      )}
      {contacts.length > 0 && (
        <>
          <h2 className="list-title">Contacts</h2>
          {contacts.map((bot) => (
            <Row key={bot.id} picture={<Avatar avatar={bot.avatar} size={49} />} title={bot.name} text={bot.about} onClick={() => void openChatWith(bot.id)} />
          ))}
        </>
      )}
      {(hits === null || hits.length > 0) && !error && <h2 className="list-title">Messages</h2>}
      {error && <p className="hint pad">{error}</p>}
      {hits === null && !error && (
        <div className="loading">
          <Spinner size={20} />
        </div>
      )}
      {hits?.map(({ message, snippet }) => {
        const chat = chats[message.chatId];
        if (!chat) return null;
        return (
          <button key={message.id} type="button" className="chat-row hit" onClick={() => jumpTo(chat.id, message.id, { side: null })}>
            <span className="chat-row-main">
              <span className="chat-row-top">
                <span className="chat-row-name">{chatName(chat, bots)}</span>
                <time>{formatWhen(message.createdAt)}</time>
              </span>
              <span className="chat-row-text two-lines" dir="auto">
                {message.role === 'user' ? 'You: ' : chat.kind === 'group' ? `${message.authorName}: ` : ''}
                <Marked text={snippet} query={query} />
              </span>
            </span>
          </button>
        );
      })}
      {nothing && <Empty icon={SearchX} title="Nothing found">{query.length < 2 && 'Type at least two letters to search in messages.'}</Empty>}
    </>
  );
}

const TIP = 'parley-install-tip';

/** Safari has no install button, so this explains where to find it. */
function InstallTip() {
  const [hidden, setHidden] = useState(() => !isIos || isStandalone() || readJson(TIP, false));
  const enough = useRef(useApp.getState().bots);
  if (hidden || !Object.keys(enough.current).length) return null;
  return (
    <div className="tip">
      <Share size={20} aria-hidden />
      <p>
        <b>Use {APP_NAME} like an app:</b> tap Share in Safari, then “Add to Home Screen”. You sign in once more there.
      </p>
      <button
        type="button"
        onClick={() => {
          writeJson(TIP, true);
          setHidden(true);
        }}
      >
        Got it
      </button>
    </div>
  );
}
