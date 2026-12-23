import { ulid } from 'ulid';

export const newId = (): string => ulid();
export const nowIso = (): string => new Date().toISOString();
export const today = (): string => nowIso().slice(0, 10);
export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const normalize = (s: string): string => s.toLowerCase().trim().replace(/\s+/g, ' ');
export const pad = (n: number, w = 5): string => String(n).padStart(w, '0');
export const encodeCursor = (key: Record<string, unknown> | undefined): string | undefined =>
  key ? Buffer.from(JSON.stringify(key)).toString('base64url') : undefined;
export const decodeCursor = (c: string | undefined): Record<string, unknown> | undefined => {
  if (!c) return undefined;
  try { return JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as Record<string, unknown>; } catch { return undefined; }
};
