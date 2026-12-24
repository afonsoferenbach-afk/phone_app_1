import { Bell, BellOff, Bookmark, Cpu, Download, EllipsisVertical, Eraser, MessageCircle, Pencil, ScrollText, Search, SearchX, Trash2, UserMinus, UserPlus } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { plainPreview } from '../../shared/text.ts';
import type { Bot, Chat } from '../../shared/types.ts';
import { clearChat, confirmDelete, saveChat } from '../components/chat-menu.ts';
import { Avatar, Empty, IconButton, Loading, Panel, Row, Section } from '../components/ui.tsx';
import { jumpTo, openChatWith, patchChat } from '../lib/actions.ts';
import { isPhone } from '../lib/device.ts';
import { formatWhen, plural } from '../lib/format.ts';
import { ask, openMenu } from '../lib/overlays.ts';
import { goBack, isReturning, navigate } from '../lib/router.ts';
import { useApp } from '../lib/state.ts';
import { Marked, useMessageSearch } from './Chats.tsx';
import { ContactForm } from './ContactForm.tsx';
import { deleteContact } from './Contacts.tsx';
import { AddMembers, EditGroup, GroupRules } from './GroupForm.tsx';
import { SearchField } from './ModelList.tsx';

/** The column on the right: details, editing, and search for the open chat. */
export function SidePanel({ chat, side }: { chat: Chat; side: string }) {
  const bots = useApp((state) => state.bots);
  if (side === 'search') return <ChatSearch chat={chat} />;
  if (side.startsWith('edit-')) {
    const bot = bots[side.slice(5)];
    if (!bot) return <Gone />;
    const back = (): void => goBack({ side: 'info' });
    return <ContactForm key={bot.id} bot={bot} onBack={back} onDone={back} />;
  }
  if (chat.kind === 'direct') {
    const bot = bots[chat.botIds[0] ?? ''];
    return bot ? <ContactInfo chat={chat} bot={bot} /> : <Gone />;
  }
  if (side === 'edit') return <EditGroup chat={chat} />;
  if (side === 'add') return <AddMembers chat={chat} />;
  return <GroupInfo chat={chat} />;
}

function Gone() {
  return (
    <Panel title="Contact info" back={{ side: null }} close>
      <Empty title="This contact was deleted" />
    </Panel>
  );
}

function Actions({ chat, edit }: { chat: Chat; edit: string }) {
  return (
    <div className="info-actions">
      <button type="button" onClick={() => navigate({ side: edit })}>
        <Pencil size={20} aria-hidden /> Edit
      </button>
      <button type="button" onClick={() => navigate({ side: 'search' })}>
        <Search size={20} aria-hidden /> Search
      </button>
      <button type="button" onClick={() => void patchChat(chat.id, { muted: !chat.muted })}>
        {chat.muted ? <Bell size={20} aria-hidden /> : <BellOff size={20} aria-hidden />} {chat.muted ? 'Unmute' : 'Mute'}
      </button>
    </div>
  );
}

const firstLines = (text: string, empty: string): ReactNode => (text.trim() ? <span className="clamp">{plainPreview(text, 240)}</span> : empty);

function ContactInfo({ chat, bot }: { chat: Chat; bot: Bot }) {
  const providers = useApp((state) => state.providers);
  const chats = useApp((state) => state.chats);
  const provider = providers[bot.providerId ?? ''];
  const groups = Object.values(chats).filter((other) => other.kind === 'group' && other.botIds.includes(bot.id));
  const edit = `edit-${bot.id}`;
  const notes = bot.memory.split('\n').filter((line) => line.trim()).length;
  return (
    <Panel title="Contact info" back={{ side: null }} close>
      <div className="info-head">
        <Avatar avatar={bot.avatar} size={120} />
        <h2>{bot.name}</h2>
        {bot.about && <p>{bot.about}</p>}
      </div>
      <Actions chat={chat} edit={edit} />
      <Section>
        <Row icon={Cpu} title={bot.modelInfo?.name || bot.model || 'No model chosen yet'} text={provider?.name ?? 'Tap to choose one'} onClick={() => navigate({ side: edit })} arrow />
        <Row icon={ScrollText} title="Instructions" text={firstLines(bot.instructions, 'None yet')} onClick={() => navigate({ side: edit })} arrow />
        <Row icon={Bookmark} title="Memory" text={notes ? plural(notes, 'note') : 'Empty'} onClick={() => navigate({ side: edit })} arrow />
      </Section>
      {groups.length > 0 && (
        <Section title={plural(groups.length, 'group in common', 'groups in common')}>
          {groups.map((group) => (
            <Row key={group.id} picture={<Avatar avatar={group.avatar} size={40} />} title={group.name} onClick={() => navigate({ chat: group.id, side: null })} />
          ))}
        </Section>
      )}
      <Section>
        <Row icon={Download} title="Save chat as text" onClick={() => void saveChat(chat)} />
        <Row icon={Eraser} title="Clear messages" onClick={() => void clearChat(chat)} danger />
        <Row icon={Trash2} title="Delete chat" onClick={() => void confirmDelete(chat)} danger />
        <Row icon={UserMinus} title={`Delete ${bot.name}`} onClick={() => void deleteContact(bot)} danger />
      </Section>
    </Panel>
  );
}

function GroupInfo({ chat }: { chat: Chat }) {
  const bots = useApp((state) => state.bots);
  const members = chat.botIds.map((id) => bots[id]).filter((bot): bot is Bot => bot !== undefined);
  const remove = async (bot: Bot): Promise<void> => {
    const yes = await ask({ title: `Remove ${bot.name} from ${chat.name}?`, confirm: 'Remove', danger: true });
    if (yes) await patchChat(chat.id, { botIds: chat.botIds.filter((id) => id !== bot.id) });
  };
  return (
    <Panel title="Group info" back={{ side: null }} close>
      <div className="info-head">
        <Avatar avatar={chat.avatar} size={120} />
        <h2>{chat.name}</h2>
        <p>Group · {plural(members.length, 'member')}</p>
      </div>
      <Actions chat={chat} edit="edit" />
      <Section title="What this group is about">
        <Row title={<span className="clamp free">{chat.description || 'Add a description. Every member reads it before answering.'}</span>} onClick={() => navigate({ side: 'edit' })} />
      </Section>
      <Section title={plural(members.length, 'member')}>
        <Row picture={<span className="round-icon small"><UserPlus size={20} aria-hidden /></span>} title="Add members" onClick={() => navigate({ side: 'add' })} />
        {members.map((bot) => (
          <Row
            key={bot.id}
            picture={<Avatar avatar={bot.avatar} size={40} />}
            title={bot.name}
            text={bot.about || bot.modelInfo?.name || bot.model}
            end={
              <IconButton
                icon={EllipsisVertical}
                size={18}
                label={`Options for ${bot.name}`}
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  openMenu(
                    [
                      { label: 'Open chat', icon: MessageCircle, onSelect: () => void openChatWith(bot.id) },
                      { label: 'Edit contact', icon: Pencil, onSelect: () => navigate({ side: `edit-${bot.id}` }) },
                      { label: 'Remove from group', icon: UserMinus, danger: true, onSelect: () => void remove(bot) },
                    ],
                    { x: box.right - 210, y: box.bottom },
                  );
                }}
              />
            }
          />
        ))}
      </Section>
      <GroupRules value={chat} onChange={(patch) => void patchChat(chat.id, patch)} />
      <Section>
        <Row icon={Download} title="Save chat as text" onClick={() => void saveChat(chat)} />
        <Row icon={Eraser} title="Clear messages" onClick={() => void clearChat(chat)} danger />
        <Row icon={Trash2} title="Delete group" onClick={() => void confirmDelete(chat)} danger />
      </Section>
    </Panel>
  );
}

/** What you searched for in each chat, for when you come back from a message you found. */
const searched = new Map<string, string>();

function ChatSearch({ chat }: { chat: Chat }) {
  const [query, setQuery] = useState(() => (isReturning() && searched.get(chat.id)) || '');
  useEffect(() => void searched.set(chat.id, query), [chat.id, query]);
  const wanted = query.trim();
  const { hits, error } = useMessageSearch(wanted, chat.id);
  return (
    <Panel title="Search messages" back={{ side: null }} close>
      <SearchField value={query} onChange={setQuery} label="Search in this chat" autoFocus />
      {error && <p className="hint pad">{error}</p>}
      {!hits && !error && <Loading label="Searching…" />}
      {hits?.map(({ message, snippet }) => (
        <button
          key={message.id}
          type="button"
          className="chat-row hit"
          // On a phone, this list covers the chat, so it has to go away.
          onClick={() => jumpTo(chat.id, message.id, isPhone() ? { side: null } : {})}
        >
          <span className="chat-row-main">
            <span className="chat-row-top">
              <span className="chat-row-name">{message.role === 'user' ? 'You' : message.authorName}</span>
              <time>{formatWhen(message.createdAt)}</time>
            </span>
            <span className="chat-row-text two-lines" dir="auto">
              <Marked text={snippet} query={wanted} />
            </span>
          </span>
        </button>
      ))}
      {wanted.length >= 2 && hits && !hits.length && <Empty icon={SearchX} title="Nothing found" />}
      {wanted.length < 2 && <p className="hint pad center">Type at least two letters.</p>}
    </Panel>
  );
}
