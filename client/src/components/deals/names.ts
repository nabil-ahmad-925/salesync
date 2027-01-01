'use client';
import { useEffect, useRef, useState } from 'react';
import { get, type Page, type Query } from '@/lib/api/client';

interface Named { name?: string; title?: string }

export async function getAll<T>(path: string, query: Query = {}, maxPages = 20): Promise<{ items: T[]; more: boolean }> {
  const items: T[] = []; let cursor: string | undefined; let pages = 0;
  do {
    const r = await get<Page<T>>(path, { ...query, limit: 100, cursor });
    items.push(...r.items); cursor = r.nextCursor; pages += 1;
  } while (cursor && pages < maxPages);
  return { items, more: !!cursor };
}

export function useNames(kind: 'contacts' | 'organizations' | 'deals' | 'leads', ids: (string | null | undefined)[]) {
  const [names, setNames] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>()); const listed = useRef(false);
  const wanted = [...new Set(ids.filter((x): x is string => !!x))].sort().join(',');
  useEffect(() => {
    const missing = wanted.split(',').filter((id) => id && !asked.current.has(id));
    if (!missing.length) return;
    missing.forEach((id) => asked.current.add(id));
    void (async () => {
      const found: Record<string, string> = {};
      if (!listed.current) {
        listed.current = true;
        const all = await getAll<Named & { id: string }>(`/${kind}`, {}, 5).catch(() => ({ items: [] as (Named & { id: string })[] }));
        for (const r of all.items) { found[r.id] = r.name ?? r.title ?? ''; asked.current.add(r.id); }
      }
      await Promise.all(missing.filter((id) => !found[id]).map((id) => get<Named>(`/${kind}/${id}`).then((r) => { found[id] = r.name ?? r.title ?? ''; }).catch(() => { found[id] = ''; })));
      setNames((n) => ({ ...n, ...found }));
    })();
  }, [kind, wanted]);
  return names;
}
