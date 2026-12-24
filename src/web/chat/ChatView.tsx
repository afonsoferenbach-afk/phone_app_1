import {
  ArrowLeft,
  Bookmark,
  Copy,
  EllipsisVertical,
  Forward,
  Info,
  MessageSquarePlus,
  Pencil,
  Reply,
  RotateCcw,
  Search,
  Star,
  StarOff,
  TextSelect,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { isLocalAddress } from '../../shared/address.ts';
import { joinNames, plainPreview, truncate } from '../../shared/text.ts';
import type { Bot, Chat, Message, Quote } from '../../shared/types.ts';
import { chatMenu } from '../components/chat-menu.ts';
import { Avatar, Button, IconButton, Loading } from '../components/ui.tsx';
import { attempt, openThread, patchMessage, resend, retryMessage, trimThread } from '../lib/actions.ts';
import { isLookingAt } from '../lib/announce.ts';
import { api } from '../lib/api.ts';
import { copyText, isTouch } from '../lib/device.ts';
import { QUICK_REACTIONS } from '../lib/emoji.ts';
import { chatName } from '../lib/format.ts';
import { send } from '../lib/live.ts';
import { ask, closeMenu, type MenuItem, openDialog, openMenu, toast } from '../lib/overlays.ts';
import { leaveChat, navigate, useRoute } from '../lib/router.ts';
import { canSpeak, speak, stopSpeaking, useSpeaking } from '../lib/speech.ts';
import { dropOutgoing, type Outgoing, putBot, useApp } from '../lib/state.ts';
import type { MessageActions } from './Bubble.tsx';
import { Composer, type ComposerHandle, type Editing } from './Composer.tsx';
import { ForwardDialog, MessageInfo, SelectText } from './dialogs.tsx';
import { type ListHandle, MessageList } from './MessageList.tsx';

const NONE: Outgoing[] = [];

export function ChatView({ chat }: { chat: Chat }) {
  const thread = useApp((state) => state.threads[chat.id]);
  const error = useApp((state) => state.threadErrors[chat.id]);
  const bots = useApp((state) => state.bots);
  const outbox = useApp((state) => state.outbox);
  const outgoing = useMemo(() => {
    const own = outbox.filter((item) => item.chatId === chat.id);
    return own.length ? own : NONE;
  }, [outbox, chat.id]);
  const members = useMemo(() => chat.botIds.map((id) => bots[id]).filter((bot): bot is Bot => bot !== undefined), [chat.botIds, bots]);
  const [readSeq] = useState(chat.readSeq);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [dropping, setDropping] = useState(false);
  const list = useRef<ListHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  const busy = chat.typing.length > 0;

  useEffect(() => {
    if (!useApp.getState().threads[chat.id]) void openThread(chat.id);
    return () => {
      stopSpeaking();
      trimThread(chat.id);
    };
  }, [chat.id]);

  // Ready to type right away, except on phones, where that would open the keyboard.
  useEffect(() => {
    if (!isTouch()) composer.current?.focus();
  }, [chat.id]);

  useMarkRead(chat, thread && !thread.hasNewer ? (thread.messages.at(-1)?.seq ?? 0) : 0);

  const latest = useRef({ chat, members, thread });
  latest.current = { chat, members, thread };

  const actions = useMemo<MessageActions>(() => {
    const quoteOf = (message: Message): Quote => ({
      messageId: message.id,
      authorName: message.authorName,
      botId: message.botId,
      text: plainPreview(message.text, 600),
      attachment: message.attachments[0] ?? null,
    });
    const reply = (message: Message): void => {
      if (message.role === 'event') return;
      setEditing(null);
      setQuote(quoteOf(message));
    };
    return {
      reply,
      jump: (id) => list.current?.show(id),
      retry: (message) => void retryMessage(message.id),
      fix: (message) => {
        const bot = useApp.getState().bots[message.botId ?? ''];
        const code = message.error?.code;
        if (bot?.providerId && (code === 'auth' || code === 'billing')) navigate({ panel: `service-${bot.providerId}` });
        else if (bot) navigate({ side: `edit-${bot.id}` });
        else navigate({ side: 'info' });
      },
      menu: (message, at) => openMenu(...messageMenu(message, at, { reply, edit: setEditing, latest: latest.current })),
      outgoingMenu: (item, at) => {
        const items: MenuItem[] = [
          ...(item.error ? [{ label: 'Try again', icon: RotateCcw, onSelect: () => resend(item) }] : []),
          ...(item.text ? [{ label: 'Copy', icon: Copy, onSelect: () => void copy(item.text) }] : []),
          { label: 'Don’t send', icon: Trash2, danger: true, onSelect: () => dropOutgoing(item.clientId) },
        ];
        openMenu(items, at);
      },
    };
  }, []);

  const saveEdit = async (messageId: string, text: string): Promise<boolean> => {
    const done = await patchMessage(messageId, { text });
    if (done) list.current?.toBottom();
    return done;
  };

  const editLast = (): void => {
    const message = editable(thread?.messages ?? []);
    if (message) setEditing({ messageId: message.id, text: message.text });
  };

  const onDrop = (event: DragEvent): void => {
    event.preventDefault();
    setDropping(false);
    composer.current?.addFiles([...event.dataTransfer.files]);
  };

  return (
    <div
      className="chat"
      onDragEnter={(event) => event.dataTransfer.types.includes('Files') && setDropping(true)}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDropping(false)}
      onDrop={onDrop}
    >
      <ChatHeader chat={chat} members={members} />
      {thread ? (
        <MessageList
          ref={list}
          chat={chat}
          thread={thread}
          outgoing={outgoing}
          bots={bots}
          members={members}
          readSeq={readSeq}
          actions={actions}
          intro={<Intro chat={chat} members={members} />}
        />
      ) : (
        <div className="messages-frame center">
          {error ? (
            <div className="load-error">
              <p>{error}</p>
              <Button kind="quiet" icon={RotateCcw} onClick={() => void openThread(chat.id)}>
                Try again
              </Button>
            </div>
          ) : (
            <Loading label="Loading messages…" />
          )}
        </div>
      )}
      <Speaking />
      <Composer
        ref={composer}
        chat={chat}
        bots={members}
        busy={busy}
        quote={quote}
        onQuote={setQuote}
        editing={editing}
        onEditing={setEditing}
        onSaveEdit={saveEdit}
        onEditLast={editLast}
        onSent={() => list.current?.toBottom()}
      />
      {dropping && <div className="drop-hint">Drop files here to send them</div>}
    </div>
  );
}

/** Tells the server, and with it your other devices, how far you have read. */
function useMarkRead(chat: Chat, seq: number): void {
  useEffect(() => {
    if (!seq || (seq <= chat.readSeq && !chat.unread && !chat.markedUnread)) return;
    const mark = (): void => {
      if (isLookingAt(chat.id)) send({ type: 'read', chatId: chat.id, seq });
    };
    mark();
    window.addEventListener('focus', mark);
    document.addEventListener('visibilitychange', mark);
    return () => {
      window.removeEventListener('focus', mark);
      document.removeEventListener('visibilitychange', mark);
    };
  }, [chat.id, chat.readSeq, chat.unread, chat.markedUnread, seq]);
}

/** Only your very last message can be changed: everything after it would no longer make sense. */
function editable(messages: Message[]): Message | undefined {
  const last = messages.findLast((message) => message.role === 'user');
  return last && !last.forwarded ? last : undefined;
}

async function copy(text: string): Promise<void> {
  toast((await copyText(text)) ? 'Copied' : 'This browser didn’t allow copying.');
}

function messageMenu(
  message: Message,
  at: { x: number; y: number },
  { reply, edit, latest }: {
    reply: (message: Message) => void;
    edit: (editing: Editing) => void;
    latest: { chat: Chat; members: Bot[]; thread: { messages: Message[] } | undefined };
  },
): Parameters<typeof openMenu> {
  const live = message.status === 'pending' || message.status === 'streaming';
  const { chat, members, thread } = latest;
  const react = (emoji: string): void => {
    closeMenu();
    void patchMessage(message.id, { reaction: message.reaction === emoji ? null : emoji });
  };
  const items: MenuItem[] = [];
  items.push({ label: 'Reply', icon: Reply, onSelect: () => reply(message) });
  if (message.text) items.push({ label: 'Copy', icon: Copy, onSelect: () => void copy(message.text) });
  if (message.text && isTouch()) {
    items.push({ label: 'Select text', icon: TextSelect, onSelect: () => openDialog(<SelectText message={message} />) });
  }
  if (!live && editable(thread?.messages ?? [])?.id === message.id) {
    items.push({ label: 'Edit', icon: Pencil, onSelect: () => edit({ messageId: message.id, text: message.text }) });
  }
  if (!live && message.role === 'bot') items.push({ label: 'Answer again', icon: RotateCcw, onSelect: () => void retryMessage(message.id) });
  if (!live && (message.text || message.attachments.length)) {
    items.push({ label: 'Forward', icon: Forward, onSelect: () => openDialog(<ForwardDialog message={message} />) });
  }
  items.push({
    label: message.starred ? 'Remove star' : 'Star',
    icon: message.starred ? StarOff : Star,
    onSelect: () => void patchMessage(message.id, { starred: !message.starred }),
  });
  if (message.text && members.length) items.push({ label: 'Remember this', icon: Bookmark, onSelect: () => remember(message, chat, members, at) });
  if (message.text && message.role === 'bot' && canSpeak()) {
    items.push({ label: 'Read aloud', icon: Volume2, onSelect: () => speak(message.id, message.text) });
  }
  items.push({ label: 'Info', icon: Info, onSelect: () => openDialog(<MessageInfo message={message} />) });
  items.push({ label: 'Delete', icon: Trash2, danger: true, onSelect: () => void remove(message) });
  const header = live ? undefined : (
    <div className="reactions" role="group" aria-label="React">
      {QUICK_REACTIONS.map((emoji) => (
        <button key={emoji} type="button" role="menuitemcheckbox" aria-checked={message.reaction === emoji} onClick={() => react(emoji)}>
          {emoji}
        </button>
      ))}
    </div>
  );
  return [items, at, header];
}

async function remove(message: Message): Promise<void> {
  const yes = await ask({
    title: 'Delete this message?',
    text: 'It disappears from all your devices, and the AI no longer sees it.',
    confirm: 'Delete',
    danger: true,
  });
  if (yes) await attempt(() => api('POST', `/chats/${message.chatId}/delete-messages`, { ids: [message.id] }));
}

/** Adds a message to what a contact always knows, also in new topics. */
function remember(message: Message, chat: Chat, members: Bot[], at: { x: number; y: number }): void {
  const save = async (bot: Bot): Promise<void> => {
    const note = truncate(message.role === 'user' ? message.text : plainPreview(message.text, 1500), 1500);
    const saved = await attempt(() => api<Bot>('POST', `/bots/${bot.id}/memory`, { note }));
    if (!saved) return;
    putBot(saved);
    toast(`${bot.name} will remember this.`, { label: 'Show', run: () => navigate({ chat: chat.id, side: `edit-${bot.id}` }) });
  };
  if (members.length === 1) return void save(members[0]!);
  openMenu(
    members.map((bot) => ({ label: bot.name, icon: Bookmark, onSelect: () => void save(bot) })),
    at,
    <p className="menu-title">Who should remember this?</p>,
  );
}

function ChatHeader({ chat, members }: { chat: Chat; members: Bot[] }) {
  const bots = useApp((state) => state.bots);
  const providers = useApp((state) => state.providers);
  const { side } = useRoute();
  const bot = members[0];
  const name = chatName(chat, bots);
  const typing = chat.typing.map((id) => bots[id]?.name).filter((value): value is string => Boolean(value));
  let subtitle: string;
  if (typing.length) subtitle = chat.kind === 'group' ? `${joinNames(typing)} ${typing.length === 1 ? 'is' : 'are'} typing…` : 'typing…';
  else if (chat.kind === 'group') subtitle = members.map((member) => member.name).join(', ') || 'No members';
  else if (!bot?.providerId || !providers[bot.providerId]) subtitle = 'No model chosen yet';
  else subtitle = [bot.modelInfo?.name ?? bot.model, providers[bot.providerId]!.name].filter(Boolean).join(' · ');

  return (
    <header className="chat-head">
      <IconButton icon={ArrowLeft} label="Back" className="chat-back" onClick={leaveChat} />
      <button type="button" className="chat-title" onClick={() => navigate({ side: side === 'info' ? null : 'info' })}>
        <Avatar avatar={chat.kind === 'group' ? chat.avatar : (bot?.avatar ?? null)} size={40} />
        <span className="chat-names">
          <span className="chat-name">{name}</span>
          <span className={typing.length ? 'chat-sub typing' : 'chat-sub'}>{subtitle}</span>
        </span>
      </button>
      <IconButton icon={MessageSquarePlus} label="New topic" onClick={() => void newTopic(chat, members)} />
      <IconButton icon={Search} label="Search in this chat" className="wide-only" onClick={() => navigate({ side: 'search' })} />
      <IconButton
        icon={EllipsisVertical}
        label="More"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          openMenu(chatMenu(chat, true), { x: box.right - 230, y: box.bottom + 4 });
        }}
      />
    </header>
  );
}

async function newTopic(chat: Chat, members: Bot[]): Promise<void> {
  const last = useApp.getState().threads[chat.id]?.messages.at(-1);
  if (!last || last.event === 'topic') return toast('This is already a new topic.');
  if (!(await attempt(() => api('POST', `/chats/${chat.id}/topic`)))) return;
  toast(`New topic. ${members.length === 1 ? `${members[0]!.name} starts` : 'Everyone starts'} fresh, without the messages above.`, {
    label: 'Undo',
    run: () => {
      const topic = useApp.getState().threads[chat.id]?.messages.findLast((message) => message.event === 'topic');
      if (topic) void attempt(() => api('POST', `/chats/${chat.id}/delete-messages`, { ids: [topic.id] }));
    },
  });
}

/** Other local programs may pass messages on to a company, so the app doesn't promise that they stay here. */
const RUN_MODELS_THEMSELVES = ['ollama', 'lmstudio', 'llamacpp', 'vllm'];

/** The first thing in every chat: who this is, and where your messages go. */
function Intro({ chat, members }: { chat: Chat; members: Bot[] }) {
  const providers = useApp((state) => state.providers);
  const services = [...new Set(members.map((bot) => providers[bot.providerId ?? '']))].filter((provider) => provider !== undefined);
  const names = joinNames(services.map((provider) => provider.name));
  const local = services.every((provider) => isLocalAddress(provider.baseUrl)) && !members.some((bot) => bot.modelInfo?.remote);
  const stays = members.every((bot) => RUN_MODELS_THEMSELVES.includes(providers[bot.providerId ?? '']?.presetId ?? '') && bot.modelInfo);
  return (
    <div className="intro">
      <Avatar avatar={chat.kind === 'group' ? chat.avatar : (members[0]?.avatar ?? null)} size={84} />
      <p className="intro-name">{chat.kind === 'group' ? chat.name : members[0]?.name}</p>
      {(chat.kind === 'group' ? chat.description : members[0]?.about) && (
        <p className="intro-about">{truncate(chat.kind === 'group' ? chat.description : members[0]!.about, 160)}</p>
      )}
      {services.length > 0 ? (
        <p className="intro-note">
          {local && stays
            ? `The AI in this chat runs on your own computer or network, with ${names}. Your messages don’t leave it.`
            : local
              ? `To answer you, messages in this chat are sent to ${names} on your own computer or network.`
              : `To answer you, messages in this chat are sent to ${names}. This app keeps them on the computer it runs on.`}
        </p>
      ) : (
        <button type="button" className="intro-note action" onClick={() => navigate({ side: members[0] ? `edit-${members[0].id}` : 'info' })}>
          Choose a model to start chatting.
        </button>
      )}
    </div>
  );
}

function Speaking() {
  const speaking = useSpeaking();
  if (!speaking) return null;
  return (
    <div className="speaking">
      <Volume2 size={18} aria-hidden /> Reading aloud
      <button type="button" onClick={stopSpeaking}>
        <VolumeX size={16} aria-hidden /> Stop
      </button>
    </div>
  );
}
