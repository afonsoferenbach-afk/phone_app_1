import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

const MIGRATIONS = [
  `
  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  ) STRICT;

  -- Services, bots and chats are few and small, so each is one JSON document.
  CREATE TABLE providers (id TEXT PRIMARY KEY, data TEXT NOT NULL, sealed_key TEXT) STRICT;
  CREATE TABLE bots (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
  CREATE TABLE chats (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;

  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    chat_id TEXT NOT NULL,
    client_id TEXT UNIQUE,
    role TEXT NOT NULL,
    bot_id TEXT,
    text TEXT NOT NULL,
    thinking TEXT NOT NULL,
    status TEXT NOT NULL,
    event TEXT,
    starred INTEGER NOT NULL DEFAULT 0,
    folded TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    rev INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX messages_by_chat ON messages (chat_id, seq);
  CREATE INDEX messages_starred ON messages (seq) WHERE starred = 1;

  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    pages INTEGER,
    content TEXT,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE message_files (
    message_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    PRIMARY KEY (message_id, file_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX message_files_by_file ON message_files (file_id);
  `,
];

export type Row = Record<string, SQLInputValue>;

/** A thin layer over SQLite that remembers prepared statements. */
export class Database {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();
  #depth = 0;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const path = join(dataDir, 'parley.db');
    this.#db = new DatabaseSync(path);
    try {
      chmodSync(path, 0o600);
    } catch {
      // Some file systems have no permissions to set.
    }
    this.#db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.#migrate();
  }

  #migrate(): void {
    const version = Number(this.get('PRAGMA user_version')?.['user_version'] ?? 0);
    if (version > MIGRATIONS.length) {
      throw new Error('The data folder was made by a newer version of this app. Update the app and start it again.');
    }
    for (let next = version; next < MIGRATIONS.length; next++) {
      this.transaction(() => {
        this.#db.exec(MIGRATIONS[next]!);
        this.#db.exec(`PRAGMA user_version = ${next + 1}`);
      });
    }
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#prepare(sql).get(...values) as Row | undefined;
  }

  all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#prepare(sql).all(...values) as Row[];
  }

  run(sql: string, ...values: SQLInputValue[]): { changes: number; lastId: number } {
    const result = this.#prepare(sql).run(...values);
    return { changes: Number(result.changes), lastId: Number(result.lastInsertRowid) };
  }

  /** Runs everything inside or nothing at all. Can be nested. */
  transaction<T>(work: () => T): T {
    if (this.#depth > 0) return work();
    this.#db.exec('BEGIN IMMEDIATE');
    this.#depth++;
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#depth--;
    }
  }

  close(): void {
    this.#statements.clear();
    this.#db.close();
  }
}
