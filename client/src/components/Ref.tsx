'use client';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { get, type Page } from '@/lib/api/client';
import type { Label, Channel, FieldOption } from '@shared/types/config';
import type { Pipeline, Stage } from '@shared/types/pipeline';
import { useMe } from './AppShell';

export type PipelineFull = Pipeline & { stages: Stage[] };
export interface Directory { id: string; name: string; email: string; avatarUrl: string | null }
interface RefData { labels: Label[]; channels: Channel[]; statuses: FieldOption[]; industries: FieldOption[]; users: Directory[]; pipelines: PipelineFull[]; reload: () => Promise<void> }
const Ctx = createContext<RefData | null>(null);
export const useRef_ = () => { const c = useContext(Ctx); if (!c) throw new Error('useRef_ outside RefProvider'); return c; };

                                                                                                                         
export function RefProvider({ children }: { children: ReactNode }) {
  const { can } = useMe();
  const [d, setD] = useState<Omit<RefData, 'reload'>>({ labels: [], channels: [], statuses: [], industries: [], users: [], pipelines: [] });
  const [ready, setReady] = useState(false);
  const load = useCallback(async () => {
    const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    const [labels, channels, opts, users, pipes] = await Promise.all([
      safe(get<{ items: Label[] }>('/labels'), { items: [] }), safe(get<{ items: Channel[] }>('/channels'), { items: [] }),
      safe(get<{ items: FieldOption[] }>('/field-options'), { items: [] }), safe(get<{ items: Directory[] }>('/users-directory'), { items: [] }),
      can('pipelines:read') ? safe(get<{ items: PipelineFull[] }>('/pipelines'), { items: [] }) : Promise.resolve({ items: [] as PipelineFull[] }),
    ]);
    setD({ labels: labels.items, channels: channels.items, statuses: opts.items.filter((o) => o.fieldKey === 'contact.status' && o.isActive), industries: opts.items.filter((o) => o.fieldKey === 'organization.industry' && o.isActive), users: users.items, pipelines: pipes.items });
    setReady(true);
  }, [can]);
  useEffect(() => { void load(); }, [load]);
  if (!ready) return <div className="empty">Loading…</div>;
  return <Ctx.Provider value={{ ...d, reload: load }}>{children}</Ctx.Provider>;
}
export type { Page };
