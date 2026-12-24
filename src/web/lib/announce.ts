import { plainPreview } from '../../shared/text.ts';
import type { Message, ServerEvent } from '../../shared/types.ts';
import { APP_NAME } from '../../shared/brand.ts';
import { isIos } from './device.ts';
import { usePreferences } from './preferences.ts';
import { getRoute, navigate } from './router.ts';
import type { AppState } from './state.ts';

/** Sounds and notifications for new replies. */

/** You are looking at this chat right now. */
export function isLookingAt(chatId: string): boolean {
  return getRoute().chat === chatId && document.visibilityState === 'visible' && document.hasFocus();
}

/** Replies that were still being written the last time we heard of them. */
const writing = new Set<string>();

export function announce(event: ServerEvent, before: AppState): void {
  if (event.type === 'hello') return writing.clear();
  if (event.type !== 'message' || event.message.role !== 'bot') return;
  const { message } = event;
  if (message.status === 'pending' || message.status === 'streaming') return void writing.add(message.id);
  if (!writing.delete(message.id) || message.status === 'stopped') return;
  if (before.chats[message.chatId]?.muted || isLookingAt(message.chatId)) return;
  const { sounds, notifications } = usePreferences.getState();
  if (sounds) playSound();
  if (notifications && !document.hasFocus()) void notify(message, before);
}

let audio: AudioContext | null = null;

/** Browsers only allow sound after you touched the page once. */
export function prepareSound(): void {
  const wake = (): void => {
    audio ??= typeof AudioContext === 'undefined' ? null : new AudioContext();
    if (audio?.state === 'suspended') audio.resume().catch(() => {});
  };
  window.addEventListener('pointerup', wake, { passive: true });
  window.addEventListener('keydown', wake, { passive: true });
}

/** Two soft notes. Made here, so there is no sound file to load. */
export function playSound(): void {
  if (!audio || audio.state !== 'running') return;
  const start = audio.currentTime + 0.02;
  for (const [i, pitch] of [880, 1318.5].entries()) {
    const at = start + i * 0.09;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.type = 'sine';
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.12, at + 0.012);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.34);
  }
}

/** On an iPhone, web apps are paused in the background, so a promise to notify would be empty there. */
export const canNotify = (): boolean => !isIos && 'Notification' in window && window.isSecureContext;

async function notify(message: Message, state: AppState): Promise<void> {
  if (!canNotify() || Notification.permission !== 'granted') return;
  const chat = state.chats[message.chatId];
  const group = chat?.kind === 'group';
  const text = message.error?.message ?? plainPreview(message.text, 160);
  const title = group ? chat.name : message.authorName || APP_NAME;
  const options: NotificationOptions = {
    body: group ? `${message.authorName}: ${text}` : text,
    icon: '/icon-192.png',
    // A new reply in the same chat takes the place of the last one.
    tag: message.chatId,
    data: { chatId: message.chatId },
  };
  const worker = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  if (worker?.active) return worker.showNotification(title, options).catch(() => {});
  try {
    const shown = new Notification(title, options);
    shown.onclick = () => {
      window.focus();
      navigate({ chat: message.chatId, panel: null, side: null });
      shown.close();
    };
  } catch {
    // Android only allows notifications through the service worker.
  }
}

/** The number on the browser tab and on the app's icon. */
export function showUnread(count: number): void {
  document.title = count ? `(${count}) ${APP_NAME}` : APP_NAME;
  const badge = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (count) badge.setAppBadge?.(count).catch(() => {});
  else badge.clearAppBadge?.().catch(() => {});
}
