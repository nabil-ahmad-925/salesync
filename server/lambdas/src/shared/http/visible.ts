import type { Permission } from '../types/permissions';
import type { Req } from './router';

/**
 * A record shown inside another one, such as the contact on a deal. Someone whose role cannot read that kind of record gets its
 * name only: every other field keeps its type but is emptied here, so the details never leave the server.
 */
export function visible<T extends { id: string; name: string }>(req: Req, area: 'contacts' | 'organizations', record: T): T;
export function visible<T extends { id: string; name: string }>(req: Req, area: 'contacts' | 'organizations', record: T | null): T | null;
export function visible<T extends { id: string; name: string }>(req: Req, area: 'contacts' | 'organizations', record: T | null): T | null {
  if (!record || req.can(`${area}:read` as Permission)) return record;
  const keep = new Set(['id', 'name', 'firstName', 'lastName']);
  const empty = (v: unknown) => (Array.isArray(v) ? [] : typeof v === 'number' ? 0 : null);
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, keep.has(k) ? v : empty(v)])) as T;
}
