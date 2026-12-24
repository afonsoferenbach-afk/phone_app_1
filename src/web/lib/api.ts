import type { ApiErrorBody } from '../../shared/types.ts';

/** A problem the server explained. `status` 0 means it couldn't be reached. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let onSignedOut: () => void = () => {};

export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

export async function api<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      signal,
      credentials: 'same-origin',
      headers: body === undefined || body instanceof Blob ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, 'Can’t reach the computer that runs this app. Check that it’s on and connected.');
  }
  const text = await response.text();
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    // Handled below: only a proxy in between answers without JSON.
  }
  if (response.ok && value !== null) return value as T;
  if (response.ok && text === 'null') return null as T;
  const problem = value as ApiErrorBody | null;
  if (response.status === 401 && problem?.code === 'signed_out') onSignedOut();
  throw new ApiError(response.status, problem?.error ?? `The server answered with an error (${response.status}).`, problem?.code);
}

export function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Try again.';
}
