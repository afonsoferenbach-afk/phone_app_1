import type { ErrorCode } from '../../shared/types.ts';
import { truncate } from '../../shared/text.ts';
import type { Connection } from './types.ts';

/** Something a service refused or failed to do, in words a person can act on. */
export class ProviderError extends Error {
  readonly code: ErrorCode;
  readonly detail: string | null;
  readonly status: number | null;
  readonly retryAfterMs: number | null;

  constructor(
    code: ErrorCode,
    message: string,
    options: { detail?: string | null; status?: number | null; retryAfterMs?: number | null; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ProviderError';
    this.code = code;
    this.detail = options.detail ? truncate(options.detail.trim(), 600) : null;
    this.status = options.status ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

const CONTEXT_PATTERN =
  /context[ _-]?(?:length|window|size)|maximum prompt length|prompt is too long|prompt contains \d+ tokens|input token count|reduce the length|(?:exceed|too many|over)[^.]{0,60}tokens|tokens[^.]{0,60}exceed|request too large|too large for model/i;
const IMAGE_PATTERN = /image|vision|multi-?modal|modalit|mmproj/i;
const FILE_PATTERN = /\bfile|\bpdf\b|document/i;
const KEY_PATTERN = /api[ _-]?key|unauthori[sz]ed|authenticat|credential|access token|bearer/i;

/** Whether an error says that the chat is longer than the model can read. */
export function isContextError(text: string): boolean {
  return CONTEXT_PATTERN.test(text);
}

/** Whether an error is about a picture or a file the model can't take. */
export function isAttachmentError(error: unknown): boolean {
  if (!(error instanceof ProviderError) || error.status === null) return false;
  if ([401, 402, 403, 429].includes(error.status)) return false;
  const text = error.detail ?? '';
  return IMAGE_PATTERN.test(text) || FILE_PATTERN.test(text);
}

/** Finds the human sentence inside the many error formats that services use. */
export function readErrorBody(body: string): { message: string | null; code: string | null } {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    const plain = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return { message: plain || null, code: null };
  }
  return readErrorValue(value);
}

export function readErrorValue(value: unknown): { message: string | null; code: string | null } {
  let code: string | null = null;
  const visit = (node: unknown, depth: number): string | null => {
    if (depth > 5 || node === null || node === undefined) return null;
    if (typeof node === 'string') return node.trim() || null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = visit(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (typeof node !== 'object') return null;
    const object = node as Record<string, unknown>;
    for (const key of ['code', 'type', 'status']) {
      if (code === null && typeof object[key] === 'string') code = object[key];
    }
    for (const detail of Array.isArray(object['details']) ? object['details'] : []) {
      const reason = (detail as Record<string, unknown> | null)?.['reason'];
      if (typeof reason === 'string') code = reason;
    }
    for (const key of ['error', 'message', 'msg', 'detail', 'errors']) {
      const found = visit(object[key], depth + 1);
      if (found) return found;
    }
    return null;
  };
  return { message: visit(value, 0), code };
}

/** Turns an HTTP error from a service into a {@link ProviderError}. */
export function httpError(
  connection: Connection,
  status: number,
  body: string,
  headers: Record<string, string | string[] | undefined> = {},
  model: string | null = null,
): ProviderError {
  const { message, code } = readErrorBody(body);
  return describeError(connection, { status, message, code, model, retryAfterMs: retryAfter(headers) });
}

export function describeError(
  connection: Connection,
  error: {
    status: number | null;
    message: string | null;
    code: string | null;
    model: string | null;
    retryAfterMs?: number | null;
    cause?: unknown;
  },
): ProviderError {
  const { status, message, model } = error;
  const code = (error.code ?? '').toLowerCase();
  const text = `${code} ${message ?? ''}`;
  const { name } = connection;
  const make = (kind: ErrorCode, sentence: string): ProviderError =>
    new ProviderError(kind, sentence, {
      detail: message,
      status,
      retryAfterMs: error.retryAfterMs ?? null,
      cause: error.cause,
    });

  if (code === 'insufficient_quota' || code === 'billing_error' || status === 402) {
    return make('billing', `Your ${name} account is out of credit. Add credit on their website, then try again.`);
  }
  if (status === 401 || code === 'api_key_invalid' || code === 'authentication_error' || code === 'invalid_api_key') {
    return make('auth', `${name} didn’t accept the API key. Check it in Settings, under AI services.`);
  }
  if (status === 403) {
    return KEY_PATTERN.test(text)
      ? make('auth', `${name} didn’t accept the API key. Check it in Settings, under AI services.`)
      : make('permission', `${name} says this account can’t use ${model ?? 'this model'}.`);
  }
  // Checked before "too many requests", because Groq reports a chat that is too long as a rate problem.
  if ((status === null || status < 500 || status === 500) && status !== 404 && status !== 429 && isContextError(text)) {
    return make('context_length', 'This chat has become longer than the model can read. Start a new topic, or clear the chat.');
  }
  if (status === 429 || code === 'rate_limit_error' || code === 'rate_limit_exceeded') {
    return make('rate_limit', `${name} is getting too many requests from you, or a free limit is used up. Wait a little, then try again.`);
  }
  if (status === 404) {
    return make(
      'not_found',
      model
        ? `${name} has no model called “${model}”. Pick another model in the contact’s settings.`
        : `Nothing answered at this address. Check the address of ${name} in Settings.`,
    );
  }
  if (status === 408 || status === 504 || code === 'timeout_error') {
    return make('timeout', `${name} took too long to answer. Try again.`);
  }
  if (status === 503 || status === 529 || code === 'overloaded_error') {
    return make('overloaded', `${name} is very busy right now. Try again in a moment.`);
  }
  if (status !== null && status >= 500) {
    return make('server', `${name} had a problem on its side. Try again in a moment.`);
  }
  if (status !== null && status >= 400) {
    return make('bad_request', `${name} couldn’t handle this message.`);
  }
  return make('server', `${name} stopped because of a problem on its side. Try again.`);
}

/** Turns a failed connection into words. */
export function networkError(connection: Connection, cause: unknown): ProviderError {
  const code = String((cause as NodeJS.ErrnoException | null)?.code ?? '');
  const detail = cause instanceof Error ? cause.message : null;
  const where = safeOrigin(connection.baseUrl);
  if (code === 'IDLE_TIMEOUT') {
    return new ProviderError('timeout', `${connection.name} stopped responding. Try again.`, { detail, cause });
  }
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO/.test(code)) {
    return new ProviderError('network', `The secure connection to ${connection.name} failed.`, { detail, cause });
  }
  if (connection.local) {
    const sameComputer = /^https?:\/\/(?:localhost|127\.|\[::1\]|host\.docker\.internal)/i.test(where);
    return new ProviderError(
      'network',
      `Can’t reach ${connection.name} at ${where}. Make sure ${
        sameComputer ? 'it’s open on the computer that runs this app' : 'that computer is on and the program is open'
      }.`,
      { detail, cause },
    );
  }
  return new ProviderError(
    'network',
    `Can’t reach ${connection.name}. Check the internet connection of the computer that runs this app.`,
    { detail, cause },
  );
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function retryAfter(headers: Record<string, string | string[] | undefined>): number | null {
  const milliseconds = Number(headers['retry-after-ms']);
  if (Number.isFinite(milliseconds) && milliseconds > 0) return milliseconds;
  const value = headers['retry-after'];
  if (typeof value !== 'string') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}
