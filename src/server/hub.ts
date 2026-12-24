import type { WebSocket } from 'ws';
import type { ClientEvent, ServerEvent } from '../shared/types.ts';

const PING_EVERY = 25_000;
/** A device this far behind is better off starting over. */
const MAX_BACKLOG = 16 * 1024 * 1024;

interface Client {
  socket: WebSocket;
  sessionId: string;
  alive: boolean;
}

/** Keeps every open device up to date. */
export class Hub {
  readonly #clients = new Set<Client>();
  readonly #timer: NodeJS.Timeout;
  onMessage: (event: ClientEvent) => void = () => {};

  constructor() {
    this.#timer = setInterval(() => this.#checkAll(), PING_EVERY);
    this.#timer.unref();
  }

  get size(): number {
    return this.#clients.size;
  }

  add(socket: WebSocket, sessionId: string, hello: ServerEvent): void {
    const client: Client = { socket, sessionId, alive: true };
    this.#clients.add(client);
    socket.on('pong', () => (client.alive = true));
    socket.on('close', () => this.#clients.delete(client));
    socket.on('error', () => socket.terminate());
    socket.on('message', (data) => {
      client.alive = true;
      let event: ClientEvent;
      try {
        event = JSON.parse(String(data)) as ClientEvent;
      } catch {
        return;
      }
      if (event?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' } satisfies ServerEvent));
      else if (event && typeof event === 'object') this.onMessage(event);
    });
    socket.send(JSON.stringify(hello));
  }

  broadcast(event: ServerEvent): void {
    if (!this.#clients.size) return;
    const text = JSON.stringify(event);
    for (const { socket } of this.#clients) {
      if (socket.readyState !== socket.OPEN) continue;
      if (socket.bufferedAmount > MAX_BACKLOG) socket.terminate();
      else socket.send(text);
    }
  }

  signOut(sessionId: string): void {
    for (const client of [...this.#clients]) {
      if (client.sessionId !== sessionId) continue;
      client.socket.send(JSON.stringify({ type: 'signed-out' } satisfies ServerEvent));
      client.socket.close(4401, 'Signed out');
      this.#clients.delete(client);
    }
  }

  #checkAll(): void {
    for (const client of this.#clients) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }

  close(): void {
    clearInterval(this.#timer);
    for (const { socket } of this.#clients) socket.close(1012, 'Restarting');
    this.#clients.clear();
  }
}
