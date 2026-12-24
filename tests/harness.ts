import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { WebSocket } from 'ws';
import type { Bot, Chat, Message, Provider, ServerEvent, Snapshot } from '../src/shared/types.ts';
import type { Config } from '../src/server/config.ts';
import { type RunningServer, startServer } from '../src/server/server.ts';
import { MockAi, type Wire } from './mock-ai.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

export function onCleanup(cleanup: () => Promise<void> | void): void {
  cleanups.push(cleanup);
}

export async function until<T>(check: () => T | Promise<T>, what = 'condition', timeout = 5000): Promise<NonNullable<T>> {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export interface Answer<T> {
  status: number;
  body: T;
  headers: Headers;
}

/** A browser on one device: keeps its cookie and listens to live events. */
export class Device {
  cookie = '';
  readonly events: ServerEvent[] = [];
  readonly messages = new Map<string, Message>();
  snapshot: Snapshot | null = null;
  socket: WebSocket | null = null;
  readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  async call<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Answer<T>> {
    const send = () =>
      fetch(this.base + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...headers,
        },
        ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
      });
    // After a restart of the server, the first request can still try the old connection.
    const response = await send().catch(send);
    const set = response.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not every answer is JSON.
    }
    return { status: response.status, body: parsed as T, headers: response.headers };
  }

  /** Like {@link call}, but fails loudly when the answer is an error. */
  async ok<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const answer = await this.call<T>(method, path, body);
    if (answer.status !== 200) throw new Error(`${method} ${path} → ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  }

  async connect(): Promise<this> {
    const socket = new WebSocket(this.base.replace('http', 'ws') + '/api/live', { headers: { cookie: this.cookie } });
    this.socket = socket;
    onCleanup(() => socket.terminate());
    socket.on('message', (data) => this.#take(JSON.parse(String(data)) as ServerEvent));
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    await until(() => this.snapshot, 'the first snapshot');
    return this;
  }

  /** Follows the same rules as the website, so a gap in the stream shows up as a failure here. */
  #take(event: ServerEvent): void {
    this.events.push(event);
    switch (event.type) {
      case 'hello':
        this.snapshot = event.snapshot;
        break;
      case 'message': {
        const known = this.messages.get(event.message.id);
        if (!known || known.rev < event.message.rev) this.messages.set(event.message.id, event.message);
        break;
      }
      case 'delta': {
        const known = this.messages.get(event.messageId);
        if (!known) throw new Error('A piece arrived for a message that was never announced.');
        if (known.text.length !== event.textAt || known.thinking.length !== event.thinkingAt) {
          throw new Error(`A piece is missing: have ${known.text.length}, next starts at ${event.textAt}.`);
        }
        this.messages.set(event.messageId, {
          ...known,
          rev: event.rev,
          text: known.text + event.text,
          thinking: known.thinking + event.thinking,
        });
        break;
      }
      case 'messages-deleted':
        for (const id of event.ids) this.messages.delete(id);
        break;
    }
  }

  async addProvider(ai: MockAi, wire: Wire, extra: Record<string, unknown> = {}): Promise<Provider> {
    const presetId = wire === 'compatible' ? 'custom' : wire;
    const { provider } = await this.ok<{ provider: Provider }>('POST', '/api/providers', {
      presetId,
      baseUrl: ai.url(wire),
      apiKey: ai.apiKey ?? 'test-key-1234',
      ...extra,
    });
    return provider;
  }

  async addBot(provider: Provider | null, model: string, extra: Partial<Bot> = {}): Promise<{ bot: Bot; chat: Chat }> {
    return this.ok('POST', '/api/bots', { name: extra.name ?? 'Luna', providerId: provider?.id ?? null, model, ...extra });
  }

  async send(chatId: string, text: string, extra: Record<string, unknown> = {}): Promise<Message> {
    return this.ok('POST', `/api/chats/${chatId}/messages`, { clientId: crypto.randomUUID(), text, ...extra });
  }

  async page(chatId: string, query = ''): Promise<{ messages: Message[]; hasOlder: boolean; hasNewer: boolean }> {
    return this.ok('GET', `/api/chats/${chatId}/messages${query}`);
  }

  /** Waits until nobody is writing in a chat, and returns everything in it. */
  async settled(chatId: string, count: number): Promise<Message[]> {
    return until(
      async () => {
        const { messages } = await this.page(chatId);
        const busy = messages.some((message) => ['pending', 'streaming'].includes(message.status));
        return !busy && messages.length >= count ? messages : null;
      },
      `${count} finished messages`,
      15_000,
    );
  }
}

export const PASSWORD = 'correct horse';

export interface World {
  server: RunningServer;
  base: string;
  dataDir: string;
  config: Config;
  /** Already signed in and listening. */
  me: Device;
  ai: MockAi;
  restart(): Promise<void>;
  newDevice(): Device;
}

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'parley-test-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function startApp(options: Partial<Config> = {}, webDir = '/nonexistent'): Promise<Omit<World, 'me' | 'ai'>> {
  const config: Config = {
    port: 0,
    host: '127.0.0.1',
    dataDir: tempDir(),
    password: null,
    publicUrl: null,
    secret: null,
    ...options,
  };
  const world = {
    config,
    dataDir: config.dataDir,
    server: await startServer(config, webDir),
    base: '',
    async restart() {
      const { port } = world.server;
      await world.server.close();
      world.server = await startServer({ ...config, port }, webDir);
    },
    newDevice: () => new Device(world.base),
  };
  world.base = `http://127.0.0.1:${world.server.port}`;
  onCleanup(() => world.server.close());
  return world;
}

/** A running app with one signed-in device, and a server that pretends to be every AI service. */
export async function startWorld(options: Partial<Config> = {}): Promise<World> {
  const ai = await new MockAi().start();
  onCleanup(() => ai.stop());
  const app = await startApp(options);
  const me = app.newDevice();
  if (options.password) await me.ok('POST', '/api/auth/login', { password: options.password });
  else await me.ok('POST', '/api/auth/setup', { password: PASSWORD, name: 'Sam', device: 'Test device' });
  await me.connect();
  return Object.assign(app, { me, ai });
}
