import { readFileSync, statSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Attachment, Device as DeviceInfo, GateState, Snapshot } from '../src/shared/types.ts';
import { checkPassword, hashPassword, SecretBox } from '../src/server/crypto.ts';
import { loadConfig } from '../src/server/config.ts';
import { onCleanup, PASSWORD, startApp, startWorld, tempDir, until } from './harness.ts';
import { PNG } from './samples.ts';

/** `fetch` doesn't let anyone set the Host header, so this goes one level deeper. */
function raw(base: string, method: string, path: string, headers: Record<string, string>, body = ''): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(base + path, { method, headers: { 'content-type': 'application/json', ...headers } }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

function tryLive(base: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(base.replace('http', 'ws') + '/api/live', { headers });
    onCleanup(() => socket.terminate());
    socket.on('open', () => resolve(101));
    socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
    socket.on('error', () => {});
  });
}

describe('first start', () => {
  it('makes its data folder, readable only by you', async () => {
    const dataDir = join(tempDir(), 'not', 'there yet');
    const app = await startApp({ dataDir });
    expect(await app.newDevice().ok('GET', '/api/gate')).toMatchObject({ state: 'setup' });
    if (process.platform !== 'win32') expect(statSync(dataDir).mode & 0o077).toBe(0);
  });

  it('can be set up from the same computer without a code, once', async () => {
    const app = await startApp();
    const me = app.newDevice();
    expect(await me.ok('GET', '/api/gate')).toEqual({ state: 'setup', needsCode: false, version: '1.0.0' } satisfies GateState);
    expect((await me.call('POST', '/api/auth/setup', { password: 'short' })).status).toBe(400);
    const done = await me.call('POST', '/api/auth/setup', { password: PASSWORD, name: 'Sam Smith' });
    expect(done.status).toBe(200);
    expect(done.headers.get('set-cookie')).toMatch(/HttpOnly/);
    expect(done.headers.get('set-cookie')).toMatch(/SameSite=Lax/);
    expect(done.headers.get('set-cookie')).not.toMatch(/Secure/);
    expect(await me.ok('GET', '/api/gate')).toMatchObject({ state: 'ready' });
    await me.connect();
    expect(me.snapshot!.settings).toMatchObject({ profileName: 'Sam Smith', profileAvatar: { text: 'SS' } });
    const other = app.newDevice();
    expect((await other.call('POST', '/api/auth/setup', { password: 'another password' })).status).toBe(409);
  });

  it.each([
    ['through a proxy', { 'x-forwarded-for': '203.0.113.9' }],
    ['from a website that points its name at this computer', { host: 'evil.example:4242' }],
    ['through a tunnel', { host: 'my-app.example.com', 'x-forwarded-proto': 'https' }],
  ])('needs the code %s', async (_name, headers) => {
    const app = await startApp();
    const setup = (code: string | null) =>
      raw(app.base, 'POST', '/api/auth/setup', headers, JSON.stringify({ password: PASSWORD, code }));
    expect(JSON.parse((await raw(app.base, 'GET', '/api/gate', headers)).body)).toMatchObject({ needsCode: true });
    expect((await setup(null)).status).toBe(403);
    expect((await setup('0000-0000')).status).toBe(403);
    expect((await setup(app.server.auth.setupCode)).status).toBe(200);
  });

  it('can’t be guessed: wrong codes are locked out', async () => {
    const app = await startApp();
    const setup = (code: string) =>
      raw(app.base, 'POST', '/api/auth/setup', { 'x-forwarded-for': '203.0.113.9' }, JSON.stringify({ password: PASSWORD, code }));
    for (let i = 0; i < 5; i++) expect((await setup('1234-0000')).status).toBe(403);
    expect((await setup(app.server.auth.setupCode)).status).toBe(429);
  });
});

describe('signing in', () => {
  it('locks an address out after five wrong passwords, and only that one', async () => {
    const world = await startWorld();
    const login = (ip: string, password: string) =>
      raw(world.base, 'POST', '/api/auth/login', { 'x-forwarded-for': ip }, JSON.stringify({ password }));
    for (let i = 0; i < 5; i++) expect((await login('203.0.113.1', 'wrong password')).status).toBe(401);
    const locked = await login('203.0.113.1', PASSWORD);
    expect(locked.status).toBe(429);
    expect(locked.body).toMatch(/Try again in \d+ seconds/);
    expect((await login('203.0.113.2', PASSWORD)).status).toBe(200);
  });

  it('keeps everyone else out', async () => {
    const { base, me, newDevice } = await startWorld();
    const stranger = newDevice();
    for (const [method, path] of [
      ['GET', '/api/starred'], ['GET', '/api/search?q=a'], ['GET', '/api/devices'], ['POST', '/api/devices/link'],
      ['GET', '/api/files/x'], ['POST', '/api/files?name=a'], ['POST', '/api/chats'], ['PATCH', '/api/settings'],
      ['POST', '/api/providers'], ['POST', '/api/auth/password'], ['GET', '/api/whatever'],
    ] as const) {
      expect((await stranger.call(method, path, method === 'GET' ? undefined : {})).status, path).toBe(401);
    }
    expect(await tryLive(base, {})).toBe(401);
    expect(await tryLive(base, { cookie: 'parley_session=made-up' })).toBe(401);
    expect(await tryLive(base, { cookie: me.cookie })).toBe(101);
  });

  it('doesn’t let other websites use your sign-in', async () => {
    const { base, me } = await startWorld();
    const cookie = { cookie: me.cookie };
    const post = (headers: Record<string, string>) => raw(base, 'POST', '/api/devices/link', { ...cookie, ...headers });
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect((await post({ origin: base })).status).toBe(200);
    expect(await tryLive(base, { ...cookie, origin: 'https://evil.example' })).toBe(403);
    expect(await tryLive(base, { ...cookie, origin: base })).toBe(101);
    expect(await tryLive(base, { ...cookie, origin: 'https://chat.example', 'x-forwarded-host': 'chat.example' })).toBe(101);
  });

  it('signs a phone in with a one-time link, and out again', async () => {
    const { me, newDevice, base } = await startWorld();
    const { urls } = await me.ok<{ urls: string[] }>('POST', '/api/devices/link');
    const token = urls[0]!.split('#')[1]!;
    const phone = newDevice();
    await phone.ok('POST', '/api/auth/link', { token, device: 'iPhone' });
    expect((await newDevice().call('POST', '/api/auth/link', { token })).status).toBe(403);
    await phone.connect();

    const devices = await me.ok<DeviceInfo[]>('GET', '/api/devices');
    expect(devices.map((d) => [d.name, d.current]).sort()).toEqual([['Test device', true], ['iPhone', false]]);
    await me.ok('DELETE', `/api/devices/${devices.find((d) => d.name === 'iPhone')!.id}`);
    await until(() => phone.events.some((e) => e.type === 'signed-out'));
    expect((await phone.call('GET', '/api/devices')).status).toBe(401);
    expect(await tryLive(base, { cookie: phone.cookie })).toBe(401);
  });

  it('signs the other devices out when the password changes', async () => {
    const { me, newDevice } = await startWorld();
    const other = newDevice();
    await other.ok('POST', '/api/auth/login', { password: PASSWORD });
    expect((await me.call('POST', '/api/auth/password', { current: 'wrong one', next: 'a new password' })).status).toBe(403);
    await me.ok('POST', '/api/auth/password', { current: PASSWORD, next: 'a new password' });
    expect((await other.call('GET', '/api/devices')).status).toBe(401);
    expect((await me.call('GET', '/api/devices')).status).toBe(200);
    expect((await other.call('POST', '/api/auth/login', { password: PASSWORD })).status).toBe(401);
    await other.ok('POST', '/api/auth/login', { password: 'a new password' });
  });

  it('takes the password from APP_PASSWORD, and follows a change of it', async () => {
    const world = await startWorld({ password: 'from the host' });
    expect((await world.newDevice().call('POST', '/api/auth/setup', { password: 'whatever else' })).status).toBe(409);
    world.config.password = 'changed on the host';
    await world.restart();
    expect((await world.me.call('GET', '/api/devices')).status).toBe(401);
    await world.newDevice().ok('POST', '/api/auth/login', { password: 'changed on the host' });
  });

  it('marks the cookie as secure behind https', async () => {
    const { base } = await startWorld();
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(response.headers.get('set-cookie')).toMatch(/; Secure/);
  });
});

describe('secrets on disk', () => {
  it('never shows or stores an API key in plain text', async () => {
    const world = await startWorld();
    const { me, ai, dataDir } = world;
    ai.apiKey = 'sk-very-secret-key-9876';
    const provider = await me.addProvider(ai, 'compatible');
    expect(provider).toMatchObject({ hasKey: true, keyTail: '9876' });
    const phone = world.newDevice();
    await phone.ok('POST', '/api/auth/login', { password: PASSWORD });
    await phone.connect();
    expect(JSON.stringify(phone.snapshot satisfies Snapshot | null)).not.toContain('sk-very-secret');
    await world.server.close();
    const files = ['parley.db', 'secret.key'].map((name) => readFileSync(join(dataDir, name)));
    for (const content of files) {
      expect(content.includes('sk-very-secret')).toBe(false);
      expect(content.includes(PASSWORD)).toBe(false);
    }
    if (process.platform !== 'win32') {
      for (const name of ['parley.db', 'secret.key']) expect(statSync(join(dataDir, name)).mode & 0o077).toBe(0);
    }
  });

  it('uses the saved key again after a restart, and says so when it can’t', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.apiKey = 'sk-key';
    const provider = await me.addProvider(ai, 'compatible');
    await world.restart();
    expect((await me.call('GET', `/api/providers/${provider.id}/models?refresh=1`)).status).toBe(200);
    world.config.secret = 'another secret';
    await world.restart();
    const answer = await me.call<{ error: string }>('GET', `/api/providers/${provider.id}/models?refresh=1`);
    expect(answer.body.error).toMatch(/can’t be read any more/);
  });

  it('checks passwords and opens sealed text only with the right key', async () => {
    const hash = await hashPassword('pässword');
    expect(await checkPassword('pässword', hash)).toBe(true);
    expect(await checkPassword('passwörd', hash)).toBe(false);
    const box = SecretBox.open(tempDir(), 'one');
    const sealed = box.seal('hello');
    expect(box.open(sealed)).toBe('hello');
    expect(SecretBox.open(tempDir(), 'two').open(sealed)).toBeNull();
    expect(box.open(sealed.slice(0, -4) + 'AAAA')).toBeNull();
  });
});

describe('files', () => {
  it('recognises files by their contents, whatever they are called', async () => {
    const { me } = await startWorld();
    const upload = (name: string, data: Uint8Array) => me.call<Attachment & { error: string }>('POST', `/api/files?name=${encodeURIComponent(name)}`, data);
    expect((await upload('photo.exe', PNG)).body).toMatchObject({ kind: 'image', mime: 'image/png' });
    expect((await upload('../../etc/passwd', new TextEncoder().encode('hi'))).body).toMatchObject({ kind: 'text', name: 'passwd' });
    const program = await upload('program.txt', new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 0, 1, 2]));
    expect(program.status).toBe(415);
    expect(program.body.error).toMatch(/can’t be sent/);
    expect((await upload('empty.txt', new Uint8Array())).status).toBe(400);
    expect((await upload('big.txt', new Uint8Array(31 * 1024 * 1024).fill(65))).status).toBe(413);
  });

  it('never lets an uploaded page run in the app', async () => {
    const { me } = await startWorld();
    const html = await me.ok<Attachment>('POST', '/api/files?name=page.html', new TextEncoder().encode('<script>alert(1)</script>'));
    const got = await me.call('GET', `/api/files/${html.id}`);
    expect(got.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(got.headers.get('content-type')).toBe('application/octet-stream');
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(got.headers.get('content-security-policy')).toContain('sandbox');
    const image = await me.ok<Attachment>('POST', `/api/files?name=${encodeURIComponent('gato "á".png')}`, PNG);
    const shown = await me.call('GET', `/api/files/${image.id}`);
    expect(shown.headers.get('content-disposition')).toBe(`inline; filename="gato ___.png"; filename*=UTF-8''gato%20%22%C3%A1%22.png`);
  });

  it('deletes files with the last message that uses them', async () => {
    const { me, dataDir } = await startWorld();
    const { chat } = await me.addBot(null, '');
    const file = await me.ok<Attachment>('POST', '/api/files?name=a.png', PNG);
    const first = await me.send(chat.id, '', { attachmentIds: [file.id] });
    const second = await me.send(chat.id, 'Again', { attachmentIds: [file.id] });
    const exists = () => me.call('GET', `/api/files/${file.id}`).then((r) => r.status === 200);
    await me.ok('POST', `/api/chats/${chat.id}/delete-messages`, { ids: [first.id] });
    expect(await exists()).toBe(true);
    await me.ok('POST', `/api/chats/${chat.id}/delete-messages`, { ids: [second.id] });
    expect(await exists()).toBe(false);
    expect(() => statSync(join(dataDir, 'files', file.id))).toThrow();
  });
});

describe('settings file', () => {
  it('reads and checks values', () => {
    expect(loadConfig({ PORT: '5000', APP_PASSWORD: ' x ' }, '/nowhere')).toMatchObject({ port: 5000, password: 'x', host: '0.0.0.0', dataDir: '/nowhere/data' });
    expect(() => loadConfig({ PORT: 'abc' }, '/nowhere')).toThrow(/PORT/);
    expect(() => loadConfig({ PUBLIC_URL: 'chat.example' }, '/nowhere')).toThrow(/PUBLIC_URL/);
    expect(loadConfig({ PUBLIC_URL: 'https://chat.example/' }, '/nowhere').publicUrl).toBe('https://chat.example');
  });
});
