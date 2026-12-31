'use client';
import { DEV_BYPASS, getAccessToken, login } from '../auth';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly issues?: unknown) { super(message); }
}
const BASE = process.env.NEXT_PUBLIC_API_BASE ?? '/api/v1';
export type Query = Record<string, string | number | boolean | undefined | null>;

export async function api<T = unknown>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  // Preview only. Loaded on demand, so the deployed site never downloads the made-up records.
  if (DEV_BYPASS) return (await import('./devMock')).devMock(method, path, body, query) as T;
  const token = await getAccessToken();
  if (!token) { await login(); throw new ApiError(401, 'unauthorized', 'Signing in…'); }
  const qs = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString() : '';
  const res = await fetch(`${BASE}${path}${qs ? `?${qs}` : ''}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  if (res.status === 401) { await login(); throw new ApiError(401, 'unauthorized', 'Signing in…'); }
  if (!res.ok) throw new ApiError(res.status, json?.error ?? 'error', json?.message ?? res.statusText, json?.issues);
  return json as T;
}
export const get = <T>(path: string, query?: Query) => api<T>('GET', path, undefined, query);
export const post = <T>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});
export const patch = <T>(path: string, body: unknown) => api<T>('PATCH', path, body);
export const put = <T>(path: string, body: unknown) => api<T>('PUT', path, body);
export const del = <T>(path: string) => api<T>('DELETE', path);

export interface Page<T> { items: T[]; nextCursor?: string }

                                                                          
export async function uploadFile(file: File, links?: { contactIds?: string[]; organizationIds?: string[]; leadIds?: string[]; dealIds?: string[] }, extra: { projectId?: string; canvasId?: string } = {}) {
  const { uploadUrl, s3Key, headers } = await post<{ uploadUrl: string; s3Key: string; headers: Record<string, string> }>('/files/upload-url', { name: file.name, mimeType: file.type || 'application/octet-stream', sizeBytes: file.size });
  const put_ = await fetch(uploadUrl, { method: 'PUT', headers, body: file });
  if (!put_.ok) throw new ApiError(put_.status, 'upload_failed', 'The upload to storage failed');
  return post<{ id: string; name: string }>('/files', { s3Key, name: file.name, mimeType: file.type || 'application/octet-stream', sizeBytes: file.size, links: { contactIds: [], organizationIds: [], leadIds: [], dealIds: [], ...links }, ...extra });
}
