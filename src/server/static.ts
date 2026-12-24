import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import type { Context } from 'hono';
import { createHash } from 'node:crypto';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};
const COMPRESSIBLE = /^(?:text|application\/(?:json|manifest)|image\/svg)/;

interface StaticFile {
  body: Buffer;
  type: string;
  etag: string;
  /** The name contains a fingerprint of the contents, so it can be kept forever. */
  permanent: boolean;
  packed: Map<'br' | 'gzip', Buffer>;
}

/** Serves the built website from memory. It is small, and this way an update can't leave half of it behind. */
export class StaticFiles {
  readonly #files = new Map<string, StaticFile>();

  constructor(dir: string) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      const url = '/' + relative(dir, path).split(sep).join('/');
      const body = readFileSync(path);
      this.#files.set(url, {
        body,
        type: TYPES[extname(path)] ?? 'application/octet-stream',
        etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 20)}"`,
        permanent: url.startsWith('/assets/'),
        packed: new Map(),
      });
    }
  }

  /** A fingerprint of the page, which names every other file it uses. */
  get build(): string {
    return this.#files.get('/index.html')?.etag ?? 'none';
  }

  serve(c: Context): Response | null {
    let path: string;
    try {
      path = decodeURIComponent(c.req.path);
    } catch {
      return null;
    }
    // Addresses inside the app, such as /chat/abc, all open the same page.
    const file = this.#files.get(path) ?? (extname(path) ? undefined : this.#files.get('/index.html'));
    if (!file) return null;
    const headers = new Headers({
      'content-type': file.type,
      etag: file.etag,
      vary: 'accept-encoding',
      'cache-control': file.permanent ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (c.req.header('if-none-match')?.includes(file.etag)) return new Response(null, { status: 304, headers });
    let body = file.body;
    if (body.length > 1000 && COMPRESSIBLE.test(file.type)) {
      const accepted = c.req.header('accept-encoding') ?? '';
      const encoding = /\bbr\b/.test(accepted) ? 'br' : /\bgzip\b/.test(accepted) ? 'gzip' : null;
      if (encoding) {
        body = pack(file, encoding);
        headers.set('content-encoding', encoding);
      }
    }
    headers.set('content-length', String(body.length));
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(body), { headers });
  }
}

function pack(file: StaticFile, encoding: 'br' | 'gzip'): Buffer {
  let packed = file.packed.get(encoding);
  if (!packed) {
    packed =
      encoding === 'br'
        ? brotliCompressSync(file.body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })
        : gzipSync(file.body);
    file.packed.set(encoding, packed);
  }
  return packed;
}
