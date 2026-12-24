import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  Download,
  Eraser,
  Info,
  Mail,
  MailOpen,
  Pin,
  PinOff,
  Search,
  Trash2,
} from 'lucide-react';
import type { Chat } from '../../shared/types.ts';
import { attempt, deleteChat, patchChat } from '../lib/actions.ts';
import { api } from '../lib/api.ts';
import { copyText, isIos, isStandalone } from '../lib/device.ts';
import { chatName } from '../lib/format.ts';
import { ask, type MenuItem, toast } from '../lib/overlays.ts';
import { navigate } from '../lib/router.ts';
import { useApp } from '../lib/state.ts';

/** What you can do with a chat. The same menu opens from the list and from the chat itself. */
export function chatMenu(chat: Chat, open: boolean): MenuItem[] {
  const unread = chat.unread > 0 || chat.markedUnread;
  const items: MenuItem[] = [];
  if (open) {
    items.push(
      { label: chat.kind === 'group' ? 'Group info' : 'Contact info', icon: Info, onSelect: () => navigate({ side: 'info' }) },
      { label: 'Search', icon: Search, onSelect: () => navigate({ side: 'search' }) },
    );
  } else {
    items.push({
      label: unread ? 'Mark as read' : 'Mark as unread',
      icon: unread ? MailOpen : Mail,
      onSelect: () => void patchChat(chat.id, { markedUnread: !unread }),
    });
  }
  items.push(
    { label: chat.pinnedAt ? 'Unpin' : 'Pin to top', icon: chat.pinnedAt ? PinOff : Pin, onSelect: () => void patchChat(chat.id, { pinned: !chat.pinnedAt }) },
    { label: chat.muted ? 'Unmute' : 'Mute', icon: chat.muted ? Bell : BellOff, onSelect: () => void patchChat(chat.id, { muted: !chat.muted }) },
    {
      label: chat.archived ? 'Unarchive' : 'Archive',
      icon: chat.archived ? ArchiveRestore : Archive,
      onSelect: () => void archive(chat),
    },
    { label: 'Save chat as text', icon: Download, onSelect: () => void saveChat(chat) },
    { label: 'Clear messages', icon: Eraser, onSelect: () => void clearChat(chat) },
    { label: chat.kind === 'group' ? 'Delete group' : 'Delete chat', icon: Trash2, danger: true, onSelect: () => void confirmDelete(chat) },
  );
  return items;
}

async function archive(chat: Chat): Promise<void> {
  if (!(await patchChat(chat.id, { archived: !chat.archived }))) return;
  if (!chat.archived) toast('Chat archived', { label: 'Undo', run: () => void patchChat(chat.id, { archived: false }) });
}

export async function clearChat(chat: Chat): Promise<void> {
  const name = chatName(chat, useApp.getState().bots);
  const yes = await ask({
    title: `Clear all messages with ${name}?`,
    text: 'Starred messages are kept. This can’t be undone.',
    confirm: 'Clear',
    danger: true,
  });
  if (yes && (await attempt(() => api('POST', `/chats/${chat.id}/clear`, { keepStarred: true })))) toast('Messages cleared');
}

export async function confirmDelete(chat: Chat): Promise<void> {
  const name = chatName(chat, useApp.getState().bots);
  const yes = await ask({
    title: chat.kind === 'group' ? `Delete the group ${name}?` : `Delete the chat with ${name}?`,
    text:
      chat.kind === 'group'
        ? 'All messages in it are deleted. Your contacts stay.'
        : `All messages in it are deleted. ${name} stays in your contacts, with instructions and memory.`,
    confirm: 'Delete',
    danger: true,
  });
  if (yes) await deleteChat(chat.id);
}

export async function saveChat(chat: Chat): Promise<void> {
  const url = `/api/chats/${chat.id}/export`;
  if (!(isIos && isStandalone())) {
    const link = document.createElement('a');
    link.href = url;
    link.download = '';
    link.click();
    return;
  }
  // An app on the Home Screen can't download files, but it can share or copy them.
  await attempt(async () => {
    const response = await fetch(url);
    if (!response.ok) return toast('The chat couldn’t be saved. Try again.');
    const text = await response.text();
    const file = new File([text], `${chatName(chat, useApp.getState().bots)}.txt`, { type: 'text/plain' });
    try {
      if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] });
    } catch (error) {
      if ((error as Error).name === 'AbortError') return;
    }
    toast((await copyText(text)) ? 'The chat was copied. Paste it wherever you like.' : 'To save this chat, open the app in Safari.');
  });
}
