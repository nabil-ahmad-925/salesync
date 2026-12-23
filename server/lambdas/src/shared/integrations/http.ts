import { HttpError } from '../http/errors';

                                                                                           
export async function api<T>(token: string, url: string, init: { method?: string; body?: unknown; allow?: number[] } = {}): Promise<T | null> {
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (init.allow?.includes(res.status)) return null;
  if (!res.ok) throw new HttpError('bad_request', `Provider error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  if (res.status === 204 || res.status === 202) return null;
  const text = await res.text();
  return text ? (JSON.parse(text) as T) : null;
}
export class GoneError extends Error {}
