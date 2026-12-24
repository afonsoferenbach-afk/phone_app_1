import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { prepareSound } from './lib/announce.ts';
import { followKeyboard } from './lib/device.ts';
import { checkGate, startLive } from './lib/live.ts';
import { navigate } from './lib/router.ts';
import './styles/base.css';
import './styles/layout.css';
import './styles/chat.css';
import './styles/panels.css';

followKeyboard();
prepareSound();
startLive();
createRoot(document.getElementById('root')!).render(<App />);
void checkGate();

// Only addresses with https, and this computer itself, may use one. Everything else works without it.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  // Sent when someone taps a notification.
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent<{ chatId?: string }>) => {
    if (event.data.chatId) navigate({ chat: event.data.chatId, panel: null, side: null });
  });
}
