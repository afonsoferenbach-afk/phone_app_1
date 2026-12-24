import type { Device } from '../shared/types.ts';
import { checkPassword, hashPassword, hashToken, newId, newToken, sameText } from './crypto.ts';
import type { Database, Row } from './db.ts';
import { UserError } from './errors.ts';

const LINK_LIFETIME = 5 * 60_000;
const FREE_ATTEMPTS = 5;
const FIRST_LOCK = 30_000;
const LONGEST_LOCK = 10 * 60_000;
const MAX_CHECKS_AT_ONCE = 4;

export const MIN_PASSWORD = 8;

export interface Session {
  id: string;
  name: string;
}

/** One owner, one password, and a list of devices that are signed in. */
export class Auth {
  readonly #db: Database;
  /** Asked when the app is set up from another device than the one it runs on. */
  readonly setupCode: string;
  onRevoked: (sessionId: string) => void = () => {};

  readonly #links = new Map<string, number>();
  readonly #failures = new Map<string, { count: number; lockedUntil: number }>();
  #checksRunning = 0;
  #passwordHash: string | null;

  constructor(db: Database) {
    this.#db = db;
    const row = db.get(`SELECT value FROM kv WHERE key = 'password'`);
    this.#passwordHash = row ? String(row['value']) : null;
    const digits = crypto.getRandomValues(new Uint32Array(1))[0]! % 100_000_000;
    this.setupCode = String(digits).padStart(8, '0').replace(/^(....)/, '$1-');
  }

  get isSetUp(): boolean {
    return this.#passwordHash !== null;
  }

  /** Uses the password from the settings file. Changing it there signs every device out. */
  async usePassword(password: string): Promise<void> {
    if (password.length < MIN_PASSWORD) {
      throw new Error(`APP_PASSWORD must have at least ${MIN_PASSWORD} characters.`);
    }
    if (this.#passwordHash && (await checkPassword(password, this.#passwordHash))) return;
    await this.#savePassword(password);
    this.revokeAll();
  }

  async setUp(password: string, code: string | null, trusted: boolean, ip: string, device: string): Promise<string> {
    if (this.isSetUp) throw new UserError(409, 'This app is already set up. Sign in with your password.');
    if (!trusted) {
      this.#checkLock(ip);
      if (!sameText((code ?? '').replace(/\D/g, ''), this.setupCode.replace(/\D/g, ''))) {
        this.#recordFailure(ip);
        throw new UserError(403, 'That code isn’t right. It’s shown in the window where the app was started.', 'bad_code');
      }
    }
    requireStrength(password);
    await this.#savePassword(password);
    return this.#createSession(device);
  }

  async signIn(password: string, ip: string, device: string): Promise<string> {
    if (!this.#passwordHash) throw new UserError(409, 'This app isn’t set up yet.');
    if (!(await this.#verify(password, ip))) throw new UserError(401, 'That password isn’t right.', 'bad_password');
    return this.#createSession(device);
  }

  async changePassword(current: string, next: string, ip: string, keep: string): Promise<void> {
    if (!(await this.#verify(current, ip))) {
      throw new UserError(403, 'Your current password isn’t right.', 'bad_password');
    }
    requireStrength(next);
    await this.#savePassword(next);
    this.revokeAll(keep);
  }

  async resetPassword(password: string): Promise<void> {
    requireStrength(password);
    await this.#savePassword(password);
    this.revokeAll();
  }

  async #savePassword(password: string): Promise<void> {
    const hash = await hashPassword(password);
    this.#db.run(
      `INSERT INTO kv (key, value) VALUES ('password', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      hash,
    );
    this.#passwordHash = hash;
  }

  async #verify(password: string, ip: string): Promise<boolean> {
    this.#checkLock(ip);
    if (this.#checksRunning >= MAX_CHECKS_AT_ONCE) throw new UserError(429, 'Too many attempts. Wait a moment.');
    this.#checksRunning++;
    try {
      if (await checkPassword(password, this.#passwordHash!)) {
        this.#failures.delete(ip);
        return true;
      }
    } finally {
      this.#checksRunning--;
    }
    this.#recordFailure(ip);
    return false;
  }

  #checkLock(ip: string): void {
    const failure = this.#failures.get(ip);
    if (!failure || failure.lockedUntil <= Date.now()) return;
    const seconds = Math.ceil((failure.lockedUntil - Date.now()) / 1000);
    const wait = seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
    throw new UserError(429, `Too many wrong attempts. Try again in ${wait}.`, 'locked');
  }

  #recordFailure(ip: string): void {
    const count = (this.#failures.get(ip)?.count ?? 0) + 1;
    const lock = count < FREE_ATTEMPTS ? 0 : Math.min(FIRST_LOCK * 2 ** (count - FREE_ATTEMPTS), LONGEST_LOCK);
    if (this.#failures.size > 10_000) this.#failures.clear();
    this.#failures.set(ip, { count, lockedUntil: Date.now() + lock });
  }

  // ---- Devices ------------------------------------------------------------------------------

  #createSession(device: string): string {
    const token = newToken();
    const now = Date.now();
    this.#db.run(
      'INSERT INTO sessions (id, token_hash, name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
      newId(),
      hashToken(token),
      device.trim().slice(0, 60) || 'Unknown device',
      now,
      now,
    );
    return token;
  }

  session(token: string | undefined): Session | null {
    if (!token) return null;
    const row = this.#db.get('SELECT * FROM sessions WHERE token_hash = ?', hashToken(token));
    if (!row) return null;
    const now = Date.now();
    if (now - Number(row['last_seen_at']) > 60_000) {
      this.#db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now, row['id']!);
    }
    return { id: String(row['id']), name: String(row['name']) };
  }

  devices(currentId: string): Device[] {
    return this.#db.all('SELECT * FROM sessions ORDER BY last_seen_at DESC').map((row: Row) => ({
      id: String(row['id']),
      name: String(row['name']),
      createdAt: Number(row['created_at']),
      lastSeenAt: Number(row['last_seen_at']),
      current: row['id'] === currentId,
    }));
  }

  revoke(id: string): void {
    this.#db.run('DELETE FROM sessions WHERE id = ?', id);
    this.onRevoked(id);
  }

  revokeAll(exceptId: string | null = null): void {
    for (const row of this.#db.all('SELECT id FROM sessions')) {
      if (row['id'] !== exceptId) this.revoke(String(row['id']));
    }
  }

  /** Makes a one-time ticket for the QR code that signs a phone in. */
  createLink(): { token: string; expiresAt: number } {
    const now = Date.now();
    for (const [hash, expiresAt] of this.#links) if (expiresAt < now) this.#links.delete(hash);
    const token = newToken();
    const expiresAt = now + LINK_LIFETIME;
    this.#links.set(hashToken(token), expiresAt);
    return { token, expiresAt };
  }

  useLink(token: string, ip: string, device: string): string {
    this.#checkLock(ip);
    const hash = hashToken(token);
    const expiresAt = this.#links.get(hash);
    this.#links.delete(hash);
    if (!expiresAt || expiresAt < Date.now()) {
      this.#recordFailure(ip);
      throw new UserError(403, 'This code has expired. Show a new one and scan it again.', 'link_expired');
    }
    return this.#createSession(device);
  }
}

function requireStrength(password: string): void {
  if (password.length < MIN_PASSWORD) {
    throw new UserError(400, `Use at least ${MIN_PASSWORD} characters for your password.`);
  }
  if (password.length > 200) throw new UserError(400, 'That password is too long.');
}
