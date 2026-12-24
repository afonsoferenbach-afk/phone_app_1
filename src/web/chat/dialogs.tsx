import { Check, Search } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { foldText, plainPreview } from '../../shared/text.ts';
import type { Message } from '../../shared/types.ts';
import { DialogBox } from '../components/Overlays.tsx';
import { Avatar, Button } from '../components/ui.tsx';
import { sendMessage } from '../lib/actions.ts';
import { copyText, isTouch } from '../lib/device.ts';
import { chatName, formatDuration, formatMoment, formatNumber, plural } from '../lib/format.ts';
import { closeDialog, toast } from '../lib/overlays.ts';
import { navigate } from '../lib/router.ts';
import { useApp } from '../lib/state.ts';

export function ForwardDialog({ message }: { message: Message }) {
  const chats = useApp((state) => state.chats);
  const bots = useApp((state) => state.bots);
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const list = useMemo(() => {
    const wanted = foldText(query.trim());
    return Object.values(chats)
      .map((chat) => ({ chat, name: chatName(chat, bots) }))
      .filter(({ name }) => foldText(name).includes(wanted))
      .sort((a, b) => b.chat.activityAt - a.chat.activityAt);
  }, [chats, bots, query]);
  const send = (): void => {
    for (const chatId of picked) {
      sendMessage(chatId, { text: message.text, attachments: message.attachments, forwardedFrom: message.authorName || 'Unknown' });
    }
    closeDialog();
    if (picked.length === 1) navigate({ chat: picked[0]!, panel: null, side: null });
    else toast(`Forwarded to ${plural(picked.length, 'chat')}`);
  };
  return (
    <DialogBox
      title="Forward to"
      className="forward"
      footer={
        <>
          <Button kind="quiet" onClick={closeDialog}>
            Cancel
          </Button>
          <Button disabled={!picked.length} onClick={send}>
            Send
          </Button>
        </>
      }
    >
      <label className="search">
        <Search size={18} aria-hidden />
        <input type="search" placeholder="Search" aria-label="Search chats" value={query} onChange={(event) => setQuery(event.target.value)} autoFocus={!isTouch()} />
      </label>
      <div className="forward-list">
        {list.map(({ chat, name }) => {
          const on = picked.includes(chat.id);
          return (
            <label key={chat.id} className="row">
              <Avatar
                avatar={chat.kind === 'group' ? chat.avatar : (bots[chat.botIds[0] ?? '']?.avatar ?? null)}
                size={40}
                badge={on && <span className="avatar-check"><Check size={12} strokeWidth={3} /></span>}
              />
              <span className="row-main">
                <span className="row-title">{name}</span>
              </span>
              <input
                type="checkbox"
                checked={on}
                onChange={() => setPicked(on ? picked.filter((id) => id !== chat.id) : [...picked, chat.id])}
              />
            </label>
          );
        })}
        {!list.length && <p className="hint">No chat found.</p>}
      </div>
    </DialogBox>
  );
}

export function SelectText({ text }: { text: string }) {
  return (
    <DialogBox
      title="Select text"
      footer={
        <>
          <Button
            kind="quiet"
            onClick={async () => {
              toast((await copyText(text)) ? 'Copied' : 'This browser didn’t allow copying.');
              closeDialog();
            }}
          >
            Copy all
          </Button>
          <Button onClick={closeDialog}>Done</Button>
        </>
      }
    >
      <div className="select-text">{text}</div>
    </DialogBox>
  );
}

const STATUS = {
  sent: 'Sent, waiting for an answer',
  delivered: 'Delivered to the AI service',
  read: 'Read and answered',
  pending: 'Waiting for the first words',
  streaming: 'Being written',
  done: 'Complete',
  stopped: 'Stopped by you',
  interrupted: 'Interrupted by a restart of the app',
  error: 'Ended with a problem',
} as const;

export function MessageInfo({ message }: { message: Message }) {
  const { meta } = message;
  const speed = meta.outputTokens && meta.totalMs && meta.firstTokenMs !== undefined ? meta.outputTokens / Math.max(0.2, (meta.totalMs - meta.firstTokenMs) / 1000) : null;
  const facts: [string, ReactNode][] = [
    [message.role === 'user' ? 'Sent' : 'Started', formatMoment(message.createdAt)],
    ['Status', STATUS[message.status]],
  ];
  if (meta.forwardedFrom) facts.push(['Written by', meta.forwardedFrom]);
  if (meta.modelName || meta.model) facts.push(['Model', meta.modelName ?? meta.model]);
  if (meta.answeredBy) facts.push(['Answered by', meta.answeredBy]);
  if (meta.providerName) facts.push(['Service', meta.providerName]);
  if (meta.firstTokenMs !== undefined) facts.push(['First words after', formatDuration(meta.firstTokenMs)]);
  if (meta.thinkingMs) facts.push(['Thinking', formatDuration(meta.thinkingMs)]);
  if (meta.totalMs !== undefined) facts.push(['Total time', formatDuration(meta.totalMs)]);
  if (meta.inputTokens !== undefined) facts.push(['Tokens read', formatNumber(meta.inputTokens)]);
  if (meta.outputTokens !== undefined) facts.push(['Tokens written', formatNumber(meta.outputTokens)]);
  if (speed && speed < 100_000) facts.push(['Speed', `${formatNumber(Math.round(speed))} tokens per second`]);
  return (
    <DialogBox title="Message info">
      {(message.text || message.attachments.length > 0) && (
        <p className="info-preview">{plainPreview(message.text, 220) || message.attachments.map((file) => file.name).join(', ')}</p>
      )}
      <dl className="facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {meta.outputTokens !== undefined && <p className="hint">Tokens are pieces of words. AI services use them to measure and charge for text.</p>}
    </DialogBox>
  );
}
