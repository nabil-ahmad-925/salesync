import { z } from 'zod';
import { FilterCondition } from '../types/config';
import { decodeCursor, encodeCursor } from '../db/util';
import { badRequest } from './errors';

export type Condition = z.infer<typeof FilterCondition>;

export const pageLimit = (q: Record<string, string>, def = 50): number => Math.min(Math.max(parseInt(q.limit ?? '', 10) || def, 1), 100);

/** One page of a list that is already in memory and in its final order, with the number of rows in the whole list. */
export function slicePage<T>(rows: T[], q: Record<string, string>): { items: T[]; nextCursor: string | null; total: number } {
  const at = q.cursor ? decodeCursor(q.cursor)?.at : 0;
  if (!Number.isInteger(at) || (at as number) < 0) throw badRequest('Invalid cursor');
  const start = at as number; const end = start + pageLimit(q);
  return { items: rows.slice(start, end), nextCursor: end < rows.length ? encodeCursor({ at: end })! : null, total: rows.length };
}
/** Lists that are also used whole, for pickers: a page when `limit` is given, everything when it is not. */
export const pageOrAll = <T>(rows: T[], q: Record<string, string>) => (q.limit ? slicePage(rows, q) : { items: rows });

const getPath = (obj: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

export function matchCondition(item: unknown, c: Condition): boolean {
  const v = getPath(item, c.field);
  const t = c.value;
  switch (c.operator) {
    case 'eq': return Array.isArray(v) ? v.includes(t) : v === t;
    case 'neq': return Array.isArray(v) ? !v.includes(t) : v !== t;
    case 'gt': return typeof v === 'number' && typeof t === 'number' ? v > t : String(v ?? '') > String(t ?? '');
    case 'gte': return typeof v === 'number' && typeof t === 'number' ? v >= t : String(v ?? '') >= String(t ?? '');
    case 'lt': return typeof v === 'number' && typeof t === 'number' ? v < t : String(v ?? '') < String(t ?? '');
    case 'lte': return typeof v === 'number' && typeof t === 'number' ? v <= t : String(v ?? '') <= String(t ?? '');
    case 'contains': return Array.isArray(v) ? v.some((x) => JSON.stringify(x).toLowerCase().includes(String(t).toLowerCase())) : String(v ?? '').toLowerCase().includes(String(t ?? '').toLowerCase());
    case 'in': return Array.isArray(t) && (Array.isArray(v) ? v.some((x) => t.includes(x)) : t.includes(v));
    case 'is_empty': return isEmpty(v);
    case 'is_not_empty': return !isEmpty(v);
  }
}
export function buildFilter<T>(match: 'all' | 'any', conditions: Condition[]): ((item: T) => boolean) | undefined {
  if (conditions.length === 0) return undefined;
  return (item) => (match === 'all' ? conditions.every((c) => matchCondition(item, c)) : conditions.some((c) => matchCondition(item, c)));
}
export function paramConditions(q: Record<string, string>, allowed: Record<string, string>): Condition[] {
  return Object.entries(allowed).flatMap(([param, field]) => (q[param] ? [{ field, operator: 'eq' as const, value: q[param] }] : []));
}
