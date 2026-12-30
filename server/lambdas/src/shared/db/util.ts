import { HttpError } from '../http/errors';
import { ulid } from 'ulid';

export const newId = (): string => ulid();
export const nowIso = (): string => new Date().toISOString();
export const today = (): string => nowIso().slice(0, 10);
export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const normalize = (s: string): string => s.toLowerCase().trim().replace(/\s+/g, ' ');
// Search prefix for GSI5 begins_with. Capped so a huge ?q= cannot exceed DynamoDB's 1024-byte sort-key limit (which would be a 500).
export const searchPrefix = (q: string): string => normalize(q).slice(0, 200);
export const pad = (n: number, w = 5): string => String(n).padStart(w, '0');
export const encodeCursor = (key: Record<string, unknown> | undefined): string | undefined =>
  key ? Buffer.from(JSON.stringify(key)).toString('base64url') : undefined;
export const decodeCursor = (c: string | undefined): Record<string, unknown> | undefined => {
  if (!c) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')); } catch { throw new HttpError('bad_request', 'Invalid cursor'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError('bad_request', 'Invalid cursor');
  return parsed as Record<string, unknown>;
};
