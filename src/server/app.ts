import { readFile } from 'node:fs/promises';
import { getConnInfo } from '@hono/node-server/conninfo';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { colorFor, initials, joinNames, truncate } from '../shared/text.ts';
import {
  type ApiErrorBody,
  type Attachment,
  type Bot,
  type Chat,
  EFFORTS,
  type GateState,
  type Message,
  type ModelInfo,
  type Provider,
  type SearchHit,
  type Snapshot,
} from '../shared/types.ts';
import { Auth, MIN_PASSWORD, type Session } from './auth.ts';
import type { Config } from './config.ts';
import { newId } from './crypto.ts';
import type { Engine } from './engine.ts';
import { UserError } from './errors.ts';
import { exportChat } from './export.ts';
import { MAX_UPLOAD, saveUpload } from './files.ts';
import { hostName, isLocalhostName, isLoopback, lanAddresses } from './network.ts';
import { ProviderError } from './providers/errors.ts';
import type { Services } from './services.ts';
import type { StaticFiles } from './static.ts';
import type { Store } from './store.ts';

export const SESSION_COOKIE = 'parley_session';
const COOKIE_DAYS = 400;
const PAGE = 50;
const MAX_TEXT = 1_000_000;

export interface AppParts {
  config: Config;
  version: string;
  store: Store;
  auth: Auth;
  services: Services;
  engine: Engine;
  files: StaticFiles;
  /** The port that was really opened, for the address in the QR code. */
  port: () => number;
}

type Env = { Variables: { session: Session } };

const text = (max: number) => z.string().max(max, `That’s too long. The limit is ${max.toLocaleString('en')} characters.`);
const id = z.string().min(1).max(64);
const device = z.string().max(100).default('');
const avatar = z.object({
  text: z.string().max(16),
  color: z.number().int().min(0).max(63),
  fileId: id.nullable(),
});

const botFields = z.object({
  name: text(60).trim().min(1, 'Give the contact a name.'),
  about: text(140).trim(),
  avatar,
  providerId: id.nullable(),
  model: text(200).trim(),
  instructions: text(40_000),
  memory: text(40_000),
  effort: z.enum(EFFORTS).nullable(),
  showThinking: z.boolean(),
  temperature: z.number().min(0).max(2).nullable(),
  contextLimit: z.number().int().min(1000).max(2_000_000).nullable(),
});

const chatFields = z.object({
  name: text(100).trim().min(1, 'Give the group a name.'),
  avatar: avatar.nullable(),
  description: text(10_000),
  botIds: z.array(id).max(20, 'A group can have up to 20 contacts.'),
  respond: z.enum(['everyone', 'mentions']),
  turns: z.enum(['one-by-one', 'together']),
  botsCanMention: z.boolean(),
});

export function createApp(parts: AppParts) {
  const { config, store, auth, services, engine } = parts;
  const app = new Hono<Env>();

  // ---- Shared by every request --------------------------------------------------------------

  app.use(async (c, next) => {
    await next();
    c.header('x-content-type-options', 'nosniff');
    c.header('x-frame-options', 'DENY');
    c.header('referrer-policy', 'no-referrer');
    c.header('permissions-policy', 'camera=(), geolocation=(), microphone=()');
    // Browsers only accept this one on secure addresses, and complain about it on others.
    if (isHttps(c)) c.header('cross-origin-opener-policy', 'same-origin');
    if (!c.res.headers.has('content-security-policy')) {
      c.header(
        'content-security-policy',
        [
          `default-src 'self'`,
          `script-src 'self'`,
          `style-src 'self' 'unsafe-inline'`,
          `img-src 'self' data: blob:`,
          `font-src 'self' data:`,
          `connect-src 'self' ws: wss:`,
          `object-src 'none'`,
          `base-uri 'none'`,
          `form-action 'self'`,
          `frame-ancestors 'none'`,
        ].join('; '),
      );
    }
  });

  app.onError((error, c) => {
    const body: ApiErrorBody = { error: 'Something went wrong. Try again.' };
    if (error instanceof UserError) {
      return c.json({ error: error.message, ...(error.code ? { code: error.code } : {}) } satisfies ApiErrorBody, error.status);
    }
    if (error instanceof ProviderError) {
      const detail = error.detail && error.code !== 'auth' ? ` (${truncate(error.detail, 200)})` : '';
      return c.json({ error: error.message + detail, code: error.code } satisfies ApiErrorBody, 422);
    }
    if (error instanceof z.ZodError) {
      return c.json({ error: error.issues[0]?.message ?? 'Something is missing.' } satisfies ApiErrorBody, 400);
    }
    if (error instanceof SyntaxError) return c.json({ error: 'That request wasn’t readable.' } satisfies ApiErrorBody, 400);
    console.error(`Problem in ${c.req.method} ${c.req.path}:`, error);
    return c.json(body, 500);
  });

  const api = new Hono<Env>();
  api.use(compress());
  api.use(async (c, next) => {
    if (!['GET', 'HEAD'].includes(c.req.method) && !isSameSite(c, config)) {
      throw new UserError(403, 'This request came from another website, so it was blocked.');
    }
    await next();
    if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store');
  });
  const smallBody = bodyLimit({
    maxSize: 4 * 1024 * 1024,
    onError: (c) => c.json({ error: 'That message is too long.' } satisfies ApiErrorBody, 413),
  });
  api.use(async (c, next) => (c.req.path === '/api/files' ? next() : smallBody(c, next)));

  const read = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => schema.parse(await c.req.json());

  const startSession = (c: Context, token: string): void => {
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttps(c),
      path: '/',
      maxAge: COOKIE_DAYS * 24 * 60 * 60,
    });
  };

  // ---- Getting in ---------------------------------------------------------------------------

  api.get('/gate', (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    const session = auth.session(token);
    // Browsers forget cookies after a while. Seeing you again starts the count from zero.
    if (session && token) startSession(c, token);
    return c.json({
      state: session ? 'ready' : auth.isSetUp ? 'login' : 'setup',
      needsCode: !auth.isSetUp && !isOwnComputer(c),
      version: parts.version,
    } satisfies GateState);
  });

  api.post('/auth/setup', async (c) => {
    const input = await read(
      c,
      z.object({
        password: text(200).min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters for your password.`),
        name: text(60).trim().default(''),
        code: z.string().max(40).nullable().default(null),
        device,
      }),
    );
    startSession(c, await auth.setUp(input.password, input.code, isOwnComputer(c), clientIp(c), input.device));
    if (input.name) store.saveSettings({ profileName: input.name, profileAvatar: letterAvatar(input.name) });
    return c.json({ ok: true });
  });

  api.post('/auth/login', async (c) => {
    const input = await read(c, z.object({ password: z.string().min(1, 'Enter your password.').max(200), device }));
    startSession(c, await auth.signIn(input.password, clientIp(c), input.device));
    return c.json({ ok: true });
  });

  api.post('/auth/link', async (c) => {
    const input = await read(c, z.object({ token: z.string().min(1).max(200), device }));
    startSession(c, auth.useLink(input.token, clientIp(c), input.device));
    return c.json({ ok: true });
  });

  // Everything below needs a signed-in device.
  api.use(async (c, next) => {
    const session = auth.session(getCookie(c, SESSION_COOKIE));
    if (!session) throw new UserError(401, 'Sign in again to continue.', 'signed_out');
    c.set('session', session);
    await next();
  });

  api.post('/auth/logout', (c) => {
    auth.revoke(c.get('session').id);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  api.post('/auth/password', async (c) => {
    if (config.password) {
      throw new UserError(409, 'The password is set by APP_PASSWORD where this app is hosted. Change it there and restart the app.');
    }
    const input = await read(c, z.object({ current: z.string().max(200), next: z.string().max(200) }));
    await auth.changePassword(input.current, input.next, clientIp(c), c.get('session').id);
    return c.json({ ok: true });
  });

  api.get('/devices', (c) => c.json(auth.devices(c.get('session').id)));

  api.delete('/devices/:id', (c) => {
    auth.revoke(c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/devices/link', (c) => {
    const { token, expiresAt } = auth.createLink();
    return c.json({ urls: linkBases(c, parts).map((base) => `${base}/link#${token}`), expiresAt });
  });

  // ---- Your profile -------------------------------------------------------------------------

  api.patch('/settings', async (c) => {
    const patch = await read(
      c,
      z
        .object({
          profileName: text(60).trim(),
          profileAbout: text(2000),
          profileAvatar: avatar,
          timeZone: z.string().max(60).refine(isTimeZone, 'Unknown time zone.'),
        })
        .partial(),
    );
    const before = store.settings.profileAvatar.fileId;
    const settings = store.saveSettings(patch);
    if (before && before !== settings.profileAvatar.fileId) store.deleteUnusedFiles([before]);
    return c.json(settings);
  });

  // ---- AI services --------------------------------------------------------------------------

  const providerOf = (c: Context): Provider => {
    const provider = store.providers.get(c.req.param('id') ?? '');
    if (!provider) throw new UserError(404, 'That service is no longer here.');
    return provider;
  };

  api.post('/providers', async (c) => {
    const input = await read(
      c,
      z.object({
        presetId: id,
        name: text(60).optional(),
        baseUrl: text(500).optional(),
        apiKey: text(1000).optional(),
        force: z.boolean().default(false),
      }),
    );
    return c.json(await services.add(input, input.force));
  });

  api.post('/providers/detect', async (c) => c.json(await services.detect()));

  api.patch('/providers/:id', async (c) => {
    const provider = providerOf(c);
    const input = await read(
      c,
      z.object({
        name: text(60).optional(),
        baseUrl: text(500).optional(),
        apiKey: text(1000).nullable().optional(),
        force: z.boolean().default(false),
      }),
    );
    return c.json(await services.update(provider, input, input.force));
  });

  api.delete('/providers/:id', (c) => {
    services.remove(providerOf(c).id);
    return c.json({ ok: true });
  });

  api.get('/providers/:id/models', async (c) => {
    const models = await services.models(providerOf(c), c.req.query('refresh') === '1');
    return c.json(models);
  });

  api.get('/providers/:id/model', async (c) => {
    const info = await services.info(providerOf(c), c.req.query('id') ?? '');
    return c.json(info satisfies ModelInfo | null);
  });

  api.post('/providers/:id/pull', async (c) => {
    const provider = providerOf(c);
    if (provider.kind !== 'ollama') throw new UserError(400, 'Only Ollama can download models from here.');
    const { model } = await read(c, z.object({ model: text(200).trim().min(1, 'Enter the name of a model.') }));
    return c.json(services.startPull(provider, model));
  });

  api.delete('/pulls/:id', (c) => {
    services.cancelPull(c.req.param('id'));
    return c.json({ ok: true });
  });

  // ---- Contacts -----------------------------------------------------------------------------

  const botOf = (c: Context): Bot => {
    const bot = store.bots.get(c.req.param('id') ?? '');
    if (!bot) throw new UserError(404, 'That contact is no longer here.');
    return bot;
  };

  const modelInfo = async (providerId: string | null, model: string, known: ModelInfo | null) => {
    const provider = providerId ? store.providers.get(providerId) : undefined;
    return provider && model ? services.info(provider, model, known) : null;
  };

  const openChat = (bot: Bot): Chat =>
    store.directChat(bot.id) ??
    store.saveChat({
      ...EMPTY_CHAT,
      id: newId(),
      kind: 'direct',
      botIds: [bot.id],
      activityAt: Date.now(),
      createdAt: Date.now(),
    });

  api.post('/bots', async (c) => {
    const input = await read(c, botFields.partial().required({ name: true, providerId: true, model: true }));
    const bot = store.saveBot({
      about: '',
      avatar: letterAvatar(input.name),
      instructions: '',
      memory: '',
      effort: null,
      showThinking: true,
      temperature: null,
      contextLimit: null,
      ...input,
      id: newId(),
      modelInfo: await modelInfo(input.providerId, input.model, null),
      createdAt: Date.now(),
    });
    return c.json({ bot, chat: openChat(bot) });
  });

  api.patch('/bots/:id', async (c) => {
    const patch = await read(c, botFields.partial());
    const before = botOf(c);
    const next = { ...before, ...patch };
    if (next.providerId !== before.providerId || next.model !== before.model) {
      next.modelInfo = await modelInfo(next.providerId, next.model, null);
      if (next.effort && !next.modelInfo?.efforts.includes(next.effort)) next.effort = null;
    }
    // Something else may have changed the contact while its new model was looked up.
    const bot = store.saveBot({ ...botOf(c), ...patch, modelInfo: next.modelInfo, effort: next.effort });
    const oldPicture = before.avatar.fileId;
    if (oldPicture && oldPicture !== bot.avatar.fileId) store.deleteUnusedFiles([oldPicture]);
    return c.json(bot);
  });

  api.post('/bots/:id/memory', async (c) => {
    const { note } = await read(c, z.object({ note: text(4000).trim().min(1, 'There is nothing to remember.') }));
    const bot = botOf(c);
    const line = `- ${note.replace(/\s*\n\s*/g, ' ')}`;
    const memory = bot.memory.trim() ? `${bot.memory.trimEnd()}\n${line}` : line;
    if (memory.length > 40_000) throw new UserError(400, `${bot.name}’s memory is full. Remove something first.`);
    return c.json(store.saveBot({ ...bot, memory }));
  });

  api.post('/bots/:id/chat', (c) => c.json(openChat(botOf(c))));

  api.delete('/bots/:id', (c) => {
    const bot = botOf(c);
    for (const chat of [...store.chats.values()]) {
      if (!chat.botIds.includes(bot.id)) continue;
      if (chat.kind === 'direct') {
        engine.deleteChat(chat.id);
        continue;
      }
      store.saveChat({ ...store.chats.get(chat.id)!, botIds: chat.botIds.filter((other) => other !== bot.id) });
      engine.removeBot(chat.id, bot.id);
      addLine(chat.id, `${bot.name} was removed`);
    }
    store.deleteBot(bot.id);
    if (bot.avatar.fileId) store.deleteUnusedFiles([bot.avatar.fileId]);
    return c.json({ ok: true });
  });

  // ---- Chats --------------------------------------------------------------------------------

  const chatOf = (c: Context): Chat => {
    const chat = store.chats.get(c.req.param('id') ?? '');
    if (!chat) throw new UserError(404, 'That chat is no longer here.');
    return chat;
  };

  /** A small grey line in the middle of the chat. */
  const addLine = (chatId: string, line: string, event: 'info' | 'topic' = 'info'): Message =>
    store.insertMessage({
      id: newId(),
      chatId,
      clientId: null,
      role: 'event',
      botId: null,
      authorName: '',
      text: line,
      thinking: '',
      attachments: [],
      quote: null,
      status: 'done',
      error: null,
      meta: {},
      starred: false,
      reaction: null,
      forwarded: false,
      edited: false,
      event,
      createdAt: Date.now(),
    });

  const existingBots = (ids: string[]): string[] => [...new Set(ids)].filter((botId) => store.bots.has(botId));
  const namesOf = (ids: string[]): string => joinNames(ids.map((botId) => store.bots.get(botId)?.name ?? 'Unknown'));

  api.post('/chats', async (c) => {
    const input = await read(
      c,
      chatFields.partial().required({ name: true, botIds: true }),
    );
    const botIds = existingBots(input.botIds);
    if (!botIds.length) throw new UserError(400, 'Pick at least one contact for the group.');
    const chat = store.saveChat({
      ...EMPTY_CHAT,
      ...input,
      id: newId(),
      kind: 'group',
      botIds,
      activityAt: Date.now(),
      createdAt: Date.now(),
    });
    addLine(chat.id, `You created the group with ${namesOf(botIds)}`);
    return c.json(chat);
  });

  api.patch('/chats/:id', async (c) => {
    const patch = await read(
      c,
      chatFields
        .extend({ pinned: z.boolean(), archived: z.boolean(), muted: z.boolean(), markedUnread: z.boolean() })
        .partial(),
    );
    const before = chatOf(c);
    const { pinned, name, avatar: picture, description, botIds, respond, turns, botsCanMention, ...common } = patch;
    let next: Chat = { ...before, ...common };
    if (pinned !== undefined) next.pinnedAt = pinned ? (before.pinnedAt ?? Date.now()) : null;
    if (before.kind === 'group') {
      next = {
        ...next,
        ...(name === undefined ? {} : { name }),
        ...(picture === undefined ? {} : { avatar: picture }),
        ...(description === undefined ? {} : { description }),
        ...(respond === undefined ? {} : { respond }),
        ...(turns === undefined ? {} : { turns }),
        ...(botsCanMention === undefined ? {} : { botsCanMention }),
      };
    }
    let added: string[] = [];
    let removed: string[] = [];
    if (before.kind === 'group' && botIds) {
      next.botIds = existingBots(botIds);
      added = next.botIds.filter((botId) => !before.botIds.includes(botId));
      removed = before.botIds.filter((botId) => !next.botIds.includes(botId));
    }
    const chat = store.saveChat(next);
    for (const botId of removed) engine.removeBot(chat.id, botId);
    if (added.length) addLine(chat.id, `You added ${namesOf(added)}`);
    if (removed.length) addLine(chat.id, `You removed ${namesOf(removed)}`);
    if (before.avatar?.fileId && before.avatar.fileId !== chat.avatar?.fileId) {
      store.deleteUnusedFiles([before.avatar.fileId]);
    }
    return c.json(store.chats.get(chat.id)!);
  });

  api.delete('/chats/:id', (c) => {
    const chat = chatOf(c);
    engine.deleteChat(chat.id);
    if (chat.avatar?.fileId) store.deleteUnusedFiles([chat.avatar.fileId]);
    return c.json({ ok: true });
  });

  api.post('/chats/:id/clear', async (c) => {
    const { keepStarred } = await read(c, z.object({ keepStarred: z.boolean().default(false) }));
    engine.clearChat(chatOf(c).id, keepStarred);
    return c.json({ ok: true });
  });

  api.post('/chats/:id/stop', (c) => {
    engine.stop(chatOf(c).id);
    return c.json({ ok: true });
  });

  api.post('/chats/:id/topic', (c) => {
    const chat = chatOf(c);
    engine.stop(chat.id);
    const last = store.messagesBefore(chat.id, Number.MAX_SAFE_INTEGER, 1)[0];
    if (last && last.event !== 'topic') addLine(chat.id, 'New topic', 'topic');
    return c.json({ ok: true });
  });

  api.get('/chats/:id/export', (c) => {
    const { name, text: content } = exportChat(store, chatOf(c));
    c.header('content-type', 'text/plain; charset=utf-8');
    c.header('content-disposition', disposition('attachment', name));
    return c.body(content);
  });

  // ---- Messages -----------------------------------------------------------------------------

  api.get('/chats/:id/messages', (c) => {
    const chat = chatOf(c);
    const around = c.req.query('around');
    if (around) {
      const target = store.getMessage(around);
      if (!target || target.chatId !== chat.id) throw new UserError(404, 'That message is gone.');
      const older = store.messagesBefore(chat.id, target.seq, PAGE / 2 + 1);
      const newer = store.messagesAfter(chat.id, target.seq - 1, PAGE / 2 + 2);
      return c.json({
        messages: [...older.slice(-PAGE / 2), ...newer.slice(0, PAGE / 2 + 1)],
        hasOlder: older.length > PAGE / 2,
        hasNewer: newer.length > PAGE / 2 + 1,
      });
    }
    const after = Number(c.req.query('after'));
    if (after) {
      const page = store.messagesAfter(chat.id, after, PAGE + 1);
      return c.json({ messages: page.slice(0, PAGE), hasOlder: true, hasNewer: page.length > PAGE });
    }
    const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
    const page = store.messagesBefore(chat.id, before, PAGE + 1);
    return c.json({ messages: page.slice(-PAGE), hasOlder: page.length > PAGE, hasNewer: false });
  });

  api.post('/chats/:id/messages', async (c) => {
    const input = await read(
      c,
      z.object({
        clientId: id,
        text: text(MAX_TEXT),
        attachmentIds: z.array(id).max(10, 'Send up to 10 files at once.').default([]),
        replyTo: id.nullable().default(null),
        forwardedFrom: text(60).nullable().default(null),
      }),
    );
    const attachments = input.attachmentIds.map((fileId): Attachment => {
      const file = store.getFile(fileId);
      if (!file) throw new UserError(404, 'A file didn’t arrive. Add it again.', 'file_missing');
      return file;
    });
    if (!input.text.trim() && !attachments.length) throw new UserError(400, 'Write something first.');
    return c.json(engine.send(chatOf(c), { ...input, attachments }));
  });

  const messageOf = (c: Context): Message => {
    const message = store.getMessage(c.req.param('id') ?? '');
    if (!message) throw new UserError(404, 'That message is gone.');
    return message;
  };

  api.get('/messages/:id', (c) => c.json(messageOf(c)));

  api.patch('/messages/:id', async (c) => {
    const input = await read(
      c,
      z.object({
        starred: z.boolean().optional(),
        reaction: z.string().min(1).max(16).nullable().optional(),
        text: text(MAX_TEXT).optional(),
      }),
    );
    if (input.text !== undefined) return c.json(engine.edit(messageOf(c).id, input.text));
    const message = messageOf(c);
    if (message.role === 'event') throw new UserError(400, 'That isn’t a message.');
    if (input.starred !== undefined) message.starred = input.starred;
    if (input.reaction !== undefined) message.reaction = input.reaction;
    return c.json(store.saveMessage(message));
  });

  api.post('/messages/:id/retry', (c) => {
    engine.retry(messageOf(c).id);
    return c.json({ ok: true });
  });

  api.post('/chats/:id/delete-messages', async (c) => {
    const { ids } = await read(c, z.object({ ids: z.array(id).min(1).max(500) }));
    engine.deleteMessages(chatOf(c).id, ids);
    return c.json({ ok: true });
  });

  api.get('/starred', (c) => c.json(store.starredMessages(500)));

  api.get('/search', (c) => {
    const query = (c.req.query('q') ?? '').slice(0, 200);
    const chatId = c.req.query('chat') ?? null;
    return c.json(
      store.searchMessages(query, 100, chatId).map((message): SearchHit => ({ message, snippet: snippet(message.text, query) })),
    );
  });

  // ---- Files --------------------------------------------------------------------------------

  const uploadLimit = bodyLimit({
    maxSize: MAX_UPLOAD,
    onError: (c) =>
      c.json({ error: `That file is too big. The limit is ${MAX_UPLOAD / 1024 / 1024} MB.` } satisfies ApiErrorBody, 413),
  });

  api.post('/files', uploadLimit, async (c) => {
    const side = (name: string): number | null => {
      const value = Number(c.req.query(name));
      return Number.isInteger(value) && value > 0 && value < 100_000 ? value : null;
    };
    const file = await saveUpload(store, {
      name: c.req.query('name') ?? '',
      data: Buffer.from(await c.req.arrayBuffer()),
      width: side('width'),
      height: side('height'),
    });
    return c.json(file);
  });

  api.get('/files/:id', async (c) => {
    const file = store.getFile(c.req.param('id'));
    const data = file && (await readFile(store.filePath(file.id)).catch(() => null));
    if (!file || !data) throw new UserError(404, 'That file is gone.');
    const inline = file.kind !== 'text' && c.req.query('download') !== '1';
    c.header('content-type', file.kind === 'text' ? 'application/octet-stream' : file.mime);
    c.header('content-disposition', disposition(inline ? 'inline' : 'attachment', file.name));
    c.header('cache-control', 'private, max-age=31536000, immutable');
    // Chrome refuses to show PDFs in a sandbox. Nothing in them can reach the app either way.
    c.header('content-security-policy', file.kind === 'pdf' ? `default-src 'none'; object-src 'self'; style-src 'unsafe-inline'` : `default-src 'none'; sandbox`);
    return c.body(new Uint8Array(data));
  });

  api.notFound((c) => c.json({ error: 'Not found.' } satisfies ApiErrorBody, 404));
  app.route('/api', api);
  app.all('/api/*', (c) => c.json({ error: 'Not found.' } satisfies ApiErrorBody, 404));

  app.on(['GET', 'HEAD'], '*', (c) => parts.files.serve(c) ?? c.text('Not found.', 404));
  return app;
}

export function snapshot(parts: Pick<AppParts, 'store' | 'services' | 'files'>): Snapshot {
  const { store, services, files } = parts;
  return {
    settings: { ...store.settings },
    providers: [...store.providers.values()],
    bots: [...store.bots.values()],
    chats: [...store.chats.values()],
    pulls: services.pulls(),
    build: files.build,
  };
}

const EMPTY_CHAT = {
  name: '',
  avatar: null,
  description: '',
  respond: 'everyone',
  turns: 'one-by-one',
  botsCanMention: false,
  pinnedAt: null,
  archived: false,
  muted: false,
  unread: 0,
  readSeq: 0,
  markedUnread: false,
  lastMessage: null,
  typing: [],
} satisfies Partial<Chat>;

function letterAvatar(name: string) {
  return { text: initials(name), color: colorFor(name), fileId: null };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The part of a message around the first word that was searched for. */
function snippet(content: string, query: string): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  const word = query.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const at = flat.toLowerCase().indexOf(word);
  const start = at > 50 ? flat.indexOf(' ', at - 40) + 1 : 0;
  return (start > 0 ? '…' : '') + truncate(flat.slice(start), 160);
}

function disposition(type: 'inline' | 'attachment', name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

// ---- Where a request comes from ---------------------------------------------------------------

function peerAddress(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? '';
  } catch {
    return '';
  }
}

/** The visitor's address. A proxy on this computer may speak for someone else, nobody else may. */
function clientIp(c: Context): string {
  const peer = peerAddress(c);
  if (!isLoopback(peer)) return peer;
  return c.req.header('x-forwarded-for')?.split(',').pop()?.trim() || peer;
}

/** True only for a browser on the very computer the app runs on. Anything passed on by a proxy doesn't count. */
function isOwnComputer(c: Context): boolean {
  if (!isLoopback(peerAddress(c))) return false;
  if (['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'via'].some((name) => c.req.header(name))) {
    return false;
  }
  return isLocalhostName(hostName(c.req.header('host') ?? ''));
}

function isHttps(c: Context): boolean {
  const forwarded = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  return (forwarded ?? new URL(c.req.url).protocol.replace(':', '')) === 'https';
}

/** Hosts under which this app is really being visited. */
export function ownHosts(headers: { host?: string; forwardedHost?: string }, config: Config): string[] {
  const hosts = [headers.host, headers.forwardedHost?.split(',')[0]?.trim()];
  if (config.publicUrl) hosts.push(new URL(config.publicUrl).host);
  return hosts.filter((host): host is string => Boolean(host)).map((host) => host.toLowerCase());
}

export function originMatches(origin: string, hosts: string[]): boolean {
  try {
    const { host, protocol } = new URL(origin);
    const withPort = `${host}:${protocol === 'https:' ? 443 : 80}`;
    return hosts.some((own) => own === host || own === withPort);
  } catch {
    return false;
  }
}

/** Other websites must not be able to press buttons here with your cookie. */
function isSameSite(c: Context, config: Config): boolean {
  const site = c.req.header('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none';
  const origin = c.req.header('origin');
  if (!origin) return true;
  return originMatches(origin, ownHosts({ host: c.req.header('host'), forwardedHost: c.req.header('x-forwarded-host') }, config));
}

/** Addresses a phone could use to open this app, the best one first. */
function linkBases(c: Context, parts: AppParts): string[] {
  if (parts.config.publicUrl) return [parts.config.publicUrl];
  const host = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host') || '';
  const here = `${isHttps(c) ? 'https' : 'http'}://${host}`;
  const lan = lanAddresses().map((address) => `http://${address}:${parts.port()}`);
  return host && !isLocalhostName(hostName(host)) ? [...new Set([here, ...lan])] : lan.length ? lan : [here];
}
