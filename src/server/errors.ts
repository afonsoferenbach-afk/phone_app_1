import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** A problem that is explained to the user, with the HTTP status that goes with it. */
export class UserError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string | undefined;

  constructor(status: ContentfulStatusCode, message: string, code?: string) {
    super(message);
    this.name = 'UserError';
    this.status = status;
    this.code = code;
  }
}
