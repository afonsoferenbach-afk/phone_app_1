import * as http from 'node:http';
import * as https from 'node:https';
import { httpError, networkError, ProviderError } from './errors.ts';
import type { Connection } from './types.ts';

const CONNECT_TIMEOUT = 15_000;
/** Models on a slow computer can need minutes before the first word. */
const IDLE_TIMEOUT = 15 * 60_000;
const MAX_JSON_BYTES = 64 * 1024 * 1024;

export interface HttpOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  signal: AbortSignal;
  idleTimeout?: number;
  connectTimeout?: number;
}

function timeoutError(code: string, message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

/**
 * Sends one request. Uses Node's own HTTP client instead of `fetch`, because `fetch` gives up
 * after five minutes without an answer, which a model on a slow computer can need.
 */
function open(url: URL, options: HttpOptions): Promise<http.IncomingMessage> {
  const { signal, method = 'GET' } = options;
  const payload = options.body === undefined ? null : Buffer.from(JSON.stringify(options.body), 'utf8');
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method,
      signal,
      headers: {
        accept: 'application/json, text/event-stream',
        ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        ...options.headers,
      },
    });
    const connecting = setTimeout(() => {
      request.destroy(timeoutError('ETIMEDOUT', 'The connection took too long.'));
    }, options.connectTimeout ?? CONNECT_TIMEOUT);
    request.once('socket', (socket) => {
      const connected = (): void => clearTimeout(connecting);
      if (!socket.connecting) connected();
      else socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', connected);
    });
    request.setTimeout(options.idleTimeout ?? IDLE_TIMEOUT, () => {
      request.destroy(timeoutError('IDLE_TIMEOUT', 'No data arrived for a long time.'));
    });
    request.once('response', (response) => {
      clearTimeout(connecting);
      resolve(response);
    });
    request.on('error', (error) => {
      clearTimeout(connecting);
      // A kept-open connection can be closed by the other side just as we use it.
      const code = (error as NodeJS.ErrnoException).code;
      if (request.reusedSocket && (code === 'ECONNRESET' || code === 'EPIPE') && !signal.aborted) {
        open(url, options).then(resolve, reject);
        return;
      }
      reject(error);
    });
    request.end(payload ?? undefined);
  });
}

async function readAll(response: http.IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error('The answer was too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Sends a request and hands back the open response. Errors come out as {@link ProviderError}. */
export async function request(
  connection: Connection,
  url: string,
  options: HttpOptions,
  model: string | null = null,
): Promise<http.IncomingMessage> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new ProviderError('bad_request', `“${url}” isn’t a valid address.`);
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new ProviderError('bad_request', 'The address must start with http:// or https://.');
  }
  let response: http.IncomingMessage;
  try {
    response = await open(target, options);
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason ?? error;
    throw networkError(connection, error);
  }
  const status = response.statusCode ?? 0;
  if (status >= 200 && status < 300) return response;
  if (status >= 300 && status < 400) {
    response.resume();
    const to = response.headers.location;
    throw new ProviderError(
      'bad_request',
      `The address of ${connection.name} has moved${to ? ` to ${to}` : ''}. Update it in Settings, under AI services.`,
      { status },
    );
  }
  let body = '';
  try {
    body = await readAll(response, 256 * 1024);
  } catch {
    // The status alone is enough to explain what happened.
  }
  if (options.signal.aborted) throw options.signal.reason;
  throw httpError(connection, status, body, response.headers, model);
}

export async function requestJson<T>(
  connection: Connection,
  url: string,
  options: HttpOptions,
  model: string | null = null,
): Promise<T> {
  const response = await request(connection, url, options, model);
  let body: string;
  try {
    body = await readAll(response, MAX_JSON_BYTES);
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason ?? error;
    throw networkError(connection, error);
  }
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new ProviderError(
      'bad_request',
      `The address of ${connection.name} answered with something that isn’t an AI service. Check the address in Settings.`,
      { detail: body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 200) },
    );
  }
}

/** Splits a stream of bytes into lines, whatever line ending the service uses. */
async function* readLines(
  connection: Connection,
  response: http.IncomingMessage,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8');
  let rest = '';
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      rest += decoder.decode(chunk, { stream: true });
      let start = 0;
      for (let i = 0; i < rest.length; i++) {
        const ch = rest.charCodeAt(i);
        if (ch !== 10 && ch !== 13) continue;
        // "\r" at the very end may be half of "\r\n". Wait for the next piece to know.
        if (ch === 13 && i === rest.length - 1) break;
        yield rest.slice(start, i);
        if (ch === 13 && rest.charCodeAt(i + 1) === 10) i++;
        start = i + 1;
      }
      rest = rest.slice(start);
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    throw networkError(connection, error);
  }
  rest += decoder.decode();
  if (rest) yield rest.replace(/\r$/, '');
}

export interface SseEvent {
  event: string | null;
  data: string;
}

/** Reads server-sent events, the format most AI services stream in. */
export async function* readSse(
  connection: Connection,
  response: http.IncomingMessage,
  signal: AbortSignal,
): AsyncGenerator<SseEvent> {
  let event: string | null = null;
  let data: string[] = [];
  for await (const line of readLines(connection, response, signal)) {
    if (line === '') {
      if (data.length) yield { event, data: data.join('\n') };
      event = null;
      data = [];
      continue;
    }
    if (line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
  }
  if (data.length) yield { event, data: data.join('\n') };
}

/** Reads one JSON value per line, the format Ollama streams in. */
export async function* readJsonLines<T>(
  connection: Connection,
  response: http.IncomingMessage,
  signal: AbortSignal,
): AsyncGenerator<T> {
  for await (const line of readLines(connection, response, signal)) {
    if (!line.trim()) continue;
    const value = parseJson<T>(line);
    if (value !== undefined) yield value;
  }
}

export function parseJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/** Joins an address and a path, whether or not the address ends in "/". */
export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path;
}
