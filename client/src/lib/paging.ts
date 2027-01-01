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
export function usePages<T, P extends Page<T> = Page<T>>(fetchPage: (cursor: string | undefined, limit: number) => Promise<P>, deps: unknown[]) {
  const [size, setSizeState] = useState(savedSize);
  const [s, setS] = useState<{ items: T[]; page: number; from: number; next?: string; last?: P }>({ items: [], page: 0, from: 1 });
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
        at.current = page; setS({ items: r.items, page, from: start.from, next: r.nextCursor ?? undefined, last: r });
        if (turning) window.scrollTo({ top: 0 });
      }
    } catch (e) { if (mine === seq.current) setError(e); } finally { if (mine === seq.current) setLoading(false); }
  }, [...deps, size]);
  useEffect(() => { starts.current = [{ from: 1 }]; at.current = 0; void load(0, false); }, [load]);
  const reload = useCallback(() => load(at.current, false), [load]);
  const pager: PagerState = {
    from: s.items.length ? s.from : 0, to: s.from + s.items.length - 1, page: s.page, size, total: s.last?.total, loading,
    next: s.next ? () => void load(s.page + 1, true) : undefined, prev: s.page > 0 ? () => void load(s.page - 1, true) : undefined,
    setSize: (n) => { localStorage.setItem(KEY, String(n)); setSizeState(n); },
  };
  return { items: s.items, setItems: (fn: (items: T[]) => T[]) => setS((x) => ({ ...x, items: fn(x.items) })), loading, error, reload, pager, more: !!s.next && s.last?.total === undefined, seen: s.last?.total ?? Math.max(pager.to, 0), last: s.last };
}

/** A list that grows with "Load more", for histories and comments. `reload` reads again as many as are shown. */
export function useMore<T>(fetchPage: (cursor: string | undefined, limit: number) => Promise<Page<T>>, deps: unknown[], size = 50) {
  const [s, setS] = useState<{ items: T[]; next?: string }>(); const [loading, setLoading] = useState(true); const [error, setError] = useState<unknown>();
  const seq = useRef(0); const shown = useRef<{ items: T[]; next?: string }>({ items: [] });
  const read = async (from: { items: T[]; next?: string }, want: number) => {
    const mine = ++seq.current; setLoading(true);
    try {
      const items = [...from.items]; let next = from.next;
      do { const r = await fetchPage(next, Math.min(100, Math.max(want - items.length, 1))); items.push(...r.items); next = r.nextCursor ?? undefined; } while (next && items.length < want && mine === seq.current);
      if (mine !== seq.current) return;
      shown.current = { items, next }; setS(shown.current); setError(undefined);
    } catch (e) { if (mine === seq.current) setError(e); } finally { if (mine === seq.current) setLoading(false); }
  };
  const latest = useRef(read); latest.current = read;
  useEffect(() => { shown.current = { items: [] }; setS(undefined); void latest.current({ items: [] }, size); }, deps);
  const reload = useCallback(() => latest.current({ items: [] }, Math.max(size, shown.current.items.length)), [size]);
  const loadMore = useCallback(async () => { if (shown.current.next) await latest.current(shown.current, shown.current.items.length + size); }, [size]);
  return { items: s?.items ?? [], ready: !!s, loading, error, reload, loadMore, more: !!s?.next };
}
