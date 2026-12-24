import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { serve } from '@hono/node-server';
import { parse as parseCookies } from 'hono/utils/cookie';
import { WebSocketServer } from 'ws';
import { APP_VERSION } from '../shared/brand.ts';
import { createApp, originMatches, ownHosts, SESSION_COOKIE, snapshot } from './app.ts';
import { Auth } from './auth.ts';
import type { Config } from './config.ts';
import { SecretBox } from './crypto.ts';
import { Engine } from './engine.ts';
import { Hub } from './hub.ts';
import { Services } from './services.ts';
import { StaticFiles } from './static.ts';
import { Store } from './store.ts';

const HOUR = 60 * 60_000;

export interface RunningServer {
  port: number;
  auth: Auth;
  store: Store;
  close(): Promise<void>;
}

/** Opens the database, starts listening, and connects all the parts. */
export async function startServer(config: Config, webDir: string): Promise<RunningServer> {
  const store = new Store(config.dataDir, SecretBox.open(config.dataDir, config.secret));
  const auth = new Auth(store.db);
  const services = new Services(store);
  const engine = new Engine(store, services);
  const hub = new Hub();
  let port = config.port;
  const parts = {
    config,
    version: APP_VERSION,
    store,
    auth,
    services,
    engine,
    files: new StaticFiles(webDir),
    port: () => port,
  };

  store.onEvent = (event) => hub.broadcast(event);
  auth.onRevoked = (sessionId) => hub.signOut(sessionId);
  hub.onMessage = (event) => {
    if (event.type !== 'read' || typeof event.chatId !== 'string' || !Number.isSafeInteger(event.seq)) return;
    const chat = store.chats.get(event.chatId);
    if (!chat || (event.seq <= chat.readSeq && !chat.markedUnread && !chat.unread)) return;
    store.refreshChat(chat.id, { readSeq: Math.max(chat.readSeq, event.seq), markedUnread: false });
  };

  if (config.password) await auth.usePassword(config.password);

  const server = await listen(createApp(parts).fetch, config).catch((error: unknown) => {
    hub.close();
    store.close();
    throw error;
  });
  port = (server.address() as AddressInfo).port;
  server.keepAliveTimeout = 65_000;

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    const refuse = (status: string): void => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (request.url?.split('?')[0] !== '/api/live') return refuse('404 Not Found');
    if (!isOwnPage(request, config)) return refuse('403 Forbidden');
    const session = auth.session(parseCookies(request.headers.cookie ?? '', SESSION_COOKIE)[SESSION_COOKIE]);
    if (!session) return refuse('401 Unauthorized');
    sockets.handleUpgrade(request, socket as Duplex, head, (ws) => {
      hub.add(ws, session.id, { type: 'hello', snapshot: snapshot(parts) });
    });
  });

  // Only now is it certain that no other copy of the app is using this data.
  engine.recover();
  const tidy = (): void => store.deleteAbandonedFiles(Date.now() - 24 * HOUR);
  tidy();
  const timers = [
    setInterval(tidy, 6 * HOUR),
    setInterval(() => {
      if (hub.size) void services.pingLocal();
    }, 60_000),
  ];
  for (const timer of timers) timer.unref();

  let closing: Promise<void> | null = null;
  return {
    port,
    auth,
    store,
    close() {
      closing ??= (async () => {
        for (const timer of timers) clearInterval(timer);
        engine.shutdown();
        services.stop();
        hub.close();
        sockets.close();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        store.close();
      })();
      return closing;
    },
  };
}

function listen(fetch: Parameters<typeof serve>[0]['fetch'], config: Config): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch, port: config.port, hostname: config.host }) as Server;
    server.once('error', reject);
    server.once('listening', () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

/** Browsers let any website open a live connection, so this checks that it is our own page asking. */
function isOwnPage(request: IncomingMessage, config: Config): boolean {
  const { origin, host } = request.headers;
  if (!origin) return true;
  return originMatches(origin, ownHosts({ host, forwardedHost: request.headers['x-forwarded-host'] as string }, config));
}
