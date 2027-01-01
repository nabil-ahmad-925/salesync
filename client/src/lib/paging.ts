'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Page } from '@/lib/api/client';

export const PAGE_SIZES = [10, 25, 50, 100];
const KEY = 'rows.per.page';
const savedSize = () => { const n = typeof window === 'undefined' ? 0 : Number(localStorage.getItem(KEY)); return PAGE_SIZES.includes(n) ? n : 25; };
export interface PagerState { from: number; to: number; page: number; size: number; total?: number; loading: boolean; next?: () => void; prev?: () => void; setSize: (n: number) => void }

/**
 * One page at a time from the server. It hands out a cursor for the next page and no total, so the start of every
 * page visited is remembered here: that is what makes "Previous" possible.
 */
export function usePages<T>(fetchPage: (cursor: string | undefined, limit: number) => Promise<Page<T>>, deps: unknown[]) {
  const [size, setSizeState] = useState(savedSize);
  const [s, setS] = useState<{ items: T[]; page: number; from: number; next?: string }>({ items: [], page: 0, from: 1 });
  const [loading, setLoading] = useState(true); const [error, setError] = useState<unknown>();
  const starts = useRef<{ cursor?: string; from: number }[]>([{ from: 1 }]); const at = useRef(0); const seq = useRef(0);
  const load = useCallback(async (page: number, turning: boolean): Promise<void> => {
    const mine = ++seq.current; setLoading(true);
    try {
      const start = starts.current[page]!;
      let r = await fetchPage(start.cursor, size);
      // A filtered page can come back empty although later ones are not.
      for (let n = 0; n < 5 && !r.items.length && r.nextCursor && mine === seq.current; n++) r = await fetchPage(r.nextCursor, size);
      if (mine !== seq.current) return;
      setError(undefined);
      if (!r.items.length && !r.nextCursor && page > 0) {
        // Turning past the end keeps the page that is shown. After a delete emptied the last page, the one before it is shown.
        if (turning) setS((x) => ({ ...x, next: undefined })); else return await load(page - 1, false);
      } else {
        starts.current = [...starts.current.slice(0, page + 1), { cursor: r.nextCursor ?? undefined, from: start.from + r.items.length }];
        at.current = page; setS({ items: r.items, page, from: start.from, next: r.nextCursor ?? undefined });
        if (turning) window.scrollTo({ top: 0 });
      }
    } catch (e) { if (mine === seq.current) setError(e); } finally { if (mine === seq.current) setLoading(false); }
  }, [...deps, size]);
  useEffect(() => { starts.current = [{ from: 1 }]; at.current = 0; void load(0, false); }, [load]);
  const reload = useCallback(() => load(at.current, false), [load]);
  const pager: PagerState = {
    from: s.items.length ? s.from : 0, to: s.from + s.items.length - 1, page: s.page, size, loading,
    next: s.next ? () => void load(s.page + 1, true) : undefined, prev: s.page > 0 ? () => void load(s.page - 1, true) : undefined,
    setSize: (n) => { localStorage.setItem(KEY, String(n)); setSizeState(n); },
  };
  return { items: s.items, setItems: (fn: (items: T[]) => T[]) => setS((x) => ({ ...x, items: fn(x.items) })), loading, error, reload, pager, more: !!s.next, seen: Math.max(pager.to, 0) };
}

export function useSlices<T>(rows: T[], resetKey = ''): { rows: T[]; pager: PagerState } {
  const [size, setSizeState] = useState(savedSize); const [pos, setPos] = useState({ key: resetKey, page: 0 });
  const last = Math.max(0, Math.ceil(rows.length / size) - 1); const page = pos.key === resetKey ? Math.min(pos.page, last) : 0;
  const go = (n: number) => { setPos({ key: resetKey, page: n }); window.scrollTo({ top: 0 }); };
  const shown = rows.slice(page * size, (page + 1) * size);
  return { rows: shown, pager: { from: rows.length ? page * size + 1 : 0, to: page * size + shown.length, page, size, total: rows.length, loading: false, next: page < last ? () => go(page + 1) : undefined, prev: page > 0 ? () => go(page - 1) : undefined, setSize: (n) => { localStorage.setItem(KEY, String(n)); setSizeState(n); setPos({ key: resetKey, page: 0 }); } } };
}
