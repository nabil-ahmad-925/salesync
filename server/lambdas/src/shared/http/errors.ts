export type ErrorCode = 'invalid_body' | 'forbidden' | 'not_found' | 'conflict' | 'duplicate' | 'project_completed' | 'unauthorized' | 'bad_request' | 'not_implemented' | 'internal';
const STATUS: Record<ErrorCode, number> = {
  invalid_body: 400, bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404,
  conflict: 409, duplicate: 409, project_completed: 409, not_implemented: 501, internal: 500,
};

export class HttpError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, message?: string, readonly issues?: unknown) {
    super(message ?? code);
    this.status = STATUS[code];
  }
}
export const notFound = (what = 'resource') => new HttpError('not_found', `${what} not found`);
export const forbidden = (msg = 'You do not have permission to do this') => new HttpError('forbidden', msg);
export const conflict = (msg = 'The record changed since you loaded it, reload and retry') => new HttpError('conflict', msg);
export const duplicate = (msg: string) => new HttpError('duplicate', msg);
export const badRequest = (msg: string) => new HttpError('bad_request', msg);
