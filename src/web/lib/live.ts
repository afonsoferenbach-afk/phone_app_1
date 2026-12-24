import type { ClientEvent, GateState, Message, ServerEvent } from '../../shared/types.ts';
import { api, setSignedOutHandler } from './api.ts';
import { announce } from './announce.ts';
import { flushOutbox, refreshThread } from './actions.ts';
import { getRoute } from './router.ts';
import { applyEvent, putMessage, setThread, useApp } from './state.ts';
import { addPiece } from './threads.ts';

/** The live connection to the server: keeps itself open, and catches up after every interruption. */

let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let answerDue: ReturnType<typeof setTimeout> | undefined;
/** Attempts in a row that didn't work. */
let failures = 0;

const { getState: get, setState: set } = useApp;

export function connect(): void {
  clearTimeout(retry);
  if (socket && socket.readyState <= WebSocket.OPEN) return;
  if (get().link !== 'offline' && get().link !== 'blocked') set({ link: 'connecting' });
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const own = new WebSocket(`${scheme}://${location.host}/api/live`);
  socket = own;
  // A sleeping computer doesn't refuse a connection, it just never answers.
  const tooLong = setTimeout(() => own.close(), 10_000);

  own.onopen = () => clearTimeout(tooLong);
  own.onmessage = (message) => {
    if (own !== socket) return;
    clearTimeout(answerDue);
    answerDue = undefined;
    take(JSON.parse(String(message.data)) as ServerEvent);
  };
  own.onclose = (event) => {
    clearTimeout(tooLong);
    if (own !== socket) return;
    socket = null;
    clearTimeout(answerDue);
    answerDue = undefined;
    if (event.code === 4401) return signedOut();
    failures++;
    // One short interruption is not worth a warning.
    if (failures > 1 || !navigator.onLine) void findOutWhy();
    else set({ link: 'connecting' });
    const wait = Math.min(15_000, 400 * 2 ** (failures - 1)) * (0.8 + Math.random() * 0.4);
    retry = setTimeout(connect, wait);
  };
}

function disconnect(): void {
  clearTimeout(retry);
  const old = socket;
  socket = null;
  old?.close();
}

/** Tells "the computer is off" apart from "signed out" and "live updates are blocked on the way". */
async function findOutWhy(): Promise<void> {
  try {
    const gate = await api<GateState>('GET', '/gate');
    if (get().link === 'online') return;
    if (gate.state === 'ready') set({ link: failures > 3 ? 'blocked' : 'connecting' });
    else signedOut();
  } catch {
    if (get().link !== 'online') set({ link: 'offline' });
  }
}

function signedOut(): void {
  disconnect();
  void checkGate();
}

/** Asks the server which screen to show, and connects when this device is signed in. */
export async function checkGate(): Promise<void> {
  try {
    const gate = await api<GateState>('GET', '/gate');
    if (gate.state === 'ready') {
      if (get().phase !== 'ready') set({ phase: 'loading' });
      connect();
      return;
    }
    set({ phase: gate.state, needsCode: gate.needsCode, threads: {}, link: 'connecting' });
  } catch {
    set({ link: 'offline' });
    clearTimeout(retry);
    retry = setTimeout(checkGate, 3000);
  }
}

export function send(event: ClientEvent): boolean {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(event));
  return true;
}

/** After a phone wakes up, its connection can look open although it's long gone. */
function wakeUp(): void {
  const { phase } = get();
  if (phase === 'setup' || phase === 'login') return;
  if (socket?.readyState === WebSocket.OPEN) {
    if (answerDue) return;
    send({ type: 'ping' });
    const asked = socket;
    answerDue = setTimeout(() => {
      answerDue = undefined;
      if (socket !== asked) return;
      disconnect();
      connect();
    }, 5000);
    return;
  }
  failures = 0;
  if (phase === 'ready') connect();
  else void checkGate();
}

type Piece = Extract<ServerEvent, { type: 'delta' }>;
/** Pieces that arrive while a message is being fetched again. */
const waiting = new Map<string, Piece[]>();

async function fetchAgain(piece: Piece): Promise<void> {
  const { messageId, chatId } = piece;
  const pieces = [piece];
  waiting.set(messageId, pieces);
  try {
    putMessage(await api<Message>('GET', `/messages/${messageId}`));
    for (const next of pieces) setThread(chatId, (thread) => (thread && addPiece(thread, next)) || thread);
  } catch {
    // Deleted meanwhile, or offline. The next connection brings everything up to date.
  } finally {
    waiting.delete(messageId);
  }
}

function take(event: ServerEvent): void {
  if (event.type === 'signed-out') return signedOut();
  if (event.type === 'delta') {
    const pieces = waiting.get(event.messageId);
    if (pieces) return void pieces.push(event);
  }
  const before = get();
  if (applyEvent(event) && event.type === 'delta') return void fetchAgain(event);
  announce(event, before);
  if (event.type === 'hello') {
    failures = 0;
    caughtUp();
  } else if (event.type === 'chat-cleared') void refreshThread(event.chatId);
}

/** Runs after every new connection: whatever happened in between is loaded again. */
function caughtUp(): void {
  const { chat } = getRoute();
  const { threads } = get();
  const open = chat ? threads[chat] : undefined;
  set({ threads: chat && open ? { [chat]: open } : {} });
  if (chat && open) void refreshThread(chat);
  void flushOutbox();
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  if (timeZone && timeZone !== get().settings.timeZone) api('PATCH', '/settings', { timeZone }).catch(() => {});
}

export function startLive(): void {
  setSignedOutHandler(signedOut);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wakeUp();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) wakeUp();
  });
  window.addEventListener('online', wakeUp);
  window.addEventListener('focus', wakeUp);
  window.addEventListener('offline', () => {
    if (get().phase === 'ready') void findOutWhy();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') wakeUp();
  }, 30_000);
}
