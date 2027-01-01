'use client';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, get, type Page } from '@/lib/api/client';
import { notify } from '@/lib/feedback';
import { Loading } from './ui';
import { usePathname } from 'next/navigation';
import type { Label, Channel, FieldOption } from '@shared/types/config';
import type { Pipeline, Stage } from '@shared/types/pipeline';

export type PipelineFull = Pipeline & { stages: Stage[] };
export interface Directory { id: string; name: string; email: string; avatarUrl: string | null }
interface RefData { labels: Label[]; channels: Channel[]; statuses: FieldOption[]; industries: FieldOption[]; users: Directory[]; pipelines: PipelineFull[]; reload: () => Promise<void> }
const Ctx = createContext<RefData | null>(null);
export const useRef_ = () => { const c = useContext(Ctx); if (!c) throw new Error('useRef_ outside RefProvider'); return c; };

export function RefProvider({ children }: { children: ReactNode }) {
  const [d, setD] = useState<Omit<RefData, 'reload'>>({ labels: [], channels: [], statuses: [], industries: [], users: [], pipelines: [] });
  const [ready, setReady] = useState(false);
  const load = useCallback(async () => {
    // A role may not be allowed to read some of these; that is normal. Anything else must be said, or the lists look empty for no reason.
    let failed = false;
    const safe = <T,>(p: Promise<T>, fallback: T) => p.catch((e) => { if (!(e instanceof ApiError && (e.status === 403 || e.status === 401))) failed = true; return fallback; });
    const [labels, channels, opts, users, pipes] = await Promise.all([
      safe(get<{ items: Label[] }>('/labels'), { items: [] }), safe(get<{ items: Channel[] }>('/channels'), { items: [] }),
      safe(get<{ items: FieldOption[] }>('/field-options'), { items: [] }), safe(get<{ items: Directory[] }>('/users-directory'), { items: [] }),
      safe(get<{ items: PipelineFull[] }>('/pipelines'), { items: [] }),
    ]);
    setD({ labels: labels.items, channels: channels.items, statuses: opts.items.filter((o) => o.fieldKey === 'contact.status' && o.isActive), industries: opts.items.filter((o) => o.fieldKey === 'organization.industry' && o.isActive), users: users.items, pipelines: pipes.items });
    setReady(true);
    if (failed) notify('Some lists could not be loaded, such as pipelines or labels. Refresh the page to try again.', 'bad');
  }, []);
  // Read again on each screen, so a label or pipeline changed elsewhere is up to date without reloading the app.
  const area = usePathname().split('/')[1];
  useEffect(() => { void load(); }, [load, area]);
  if (!ready) return <Loading />;
  return <Ctx.Provider value={{ ...d, reload: load }}>{children}</Ctx.Provider>;
}
export type { Page };
