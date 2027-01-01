'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DndContext, DragOverlay, useDroppable, type DragEndEvent } from '@dnd-kit/core';
import { patch, type Query } from '@/lib/api/client';
import { ErrorBox, Loading, money } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { Icon } from '@/components/icons';
import { columnSteps, useDragSensors } from '@/lib/drag';
import { getAll, useNames } from './names';
import type { Deal } from '@shared/types/deal';

export type ForecastCard = Deal & { organization: { id: string; name: string } | null; owner: { id: string; name: string } | null; rotten: boolean; activityWarning: boolean };
type Sums = Record<string, number>;
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const add = (s: Sums, currency: string, v: number) => { s[currency] = (s[currency] ?? 0) + v; };
const show = (s: Sums, fallback: string) => Object.entries(s).map(([c, v]) => money({ amount: Math.round(v * 100) / 100, currency: c })).join(' + ') || `${fallback}\u00a00`;

function Month({ id, label, weighted, won, total, currency, children }: { id: string; label: string; weighted: Sums; won: Sums; total: Sums; currency: string; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <section ref={setNodeRef} className={`fmonth ${isOver ? 'over' : ''}`} aria-label={label}>
      <header><h3>{label}</h3><div className="fsums">
        <div title="Open deals, weighted by their chance of being won"><Icon name="scale" size={13} /> {show(weighted, currency)}</div>
        <div className="wonsum" title="Won deals">+{show(won, currency)}</div>
        <div className="totalsum" title="Weighted open deals plus won deals">{show(total, currency)}</div>
      </div></header>
      <div className="fbody">{children}</div>
    </section>
  );
}

export function Forecast({ pipelineId, query, showLost, offset, months, tick, renderCard }: {
  pipelineId: string; query: Query; showLost: boolean; offset: number; months: number; tick: number; renderCard: (d: ForecastCard, person: string | undefined, overlay?: boolean) => ReactNode;
}) {
  const { can, me } = useMe(); const { users, pipelines } = useRef_();
  const [deals, setDeals] = useState<Deal[]>(); const [error, setError] = useState<unknown>(); const [active, setActive] = useState<string | null>(null);
  const sensors = useDragSensors(columnSteps); const [loading, setLoading] = useState(true); const seq = useRef(0);
  const q = JSON.stringify(query);
  const load = useCallback(async () => {
    const mine = ++seq.current; setLoading(true);
    try { const all = (await getAll<Deal>('/deals', JSON.parse(q) as Query)).items; if (mine !== seq.current) return; setDeals(all.filter((d) => d.pipelineId === pipelineId && (showLost || d.status !== 'lost'))); setError(undefined); }
    catch (e) { if (mine === seq.current) { setError(e); setDeals([]); } } finally { if (mine === seq.current) setLoading(false); }
  }, [q, pipelineId, showLost]);
  useEffect(() => { void load(); }, [load, tick]);
  const orgs = useNames('organizations', deals?.map((d) => d.organizationId) ?? []);
  const people = useNames('contacts', deals?.map((d) => d.contactId) ?? []);
  const pipeline = pipelines.find((p) => p.id === pipelineId);

  const chance = (d: Deal) => (pipeline?.dealProbabilityEnabled ? d.probability ?? pipeline.stages.find((s) => s.id === d.stageId)?.probability ?? 100 : 100);
  const card = (d: Deal): ForecastCard => {
    const days = pipeline?.stages.find((s) => s.id === d.stageId)?.rottenAfterDays;
    return {
      ...d,
      organization: d.organizationId && orgs[d.organizationId] ? { id: d.organizationId, name: orgs[d.organizationId]! } : null,
      owner: { id: d.ownerId, name: users.find((u) => u.id === d.ownerId)?.name ?? (d.ownerId === me.user.id ? me.user.name : '') },
      rotten: !!days && d.status === 'open' && Date.now() - Date.parse(d.stageChangedAt) > days * 86_400_000,
      activityWarning: d.status === 'open' && (!d.nextActivityAt || Date.parse(d.nextActivityAt) < Date.now()),
    };
  };
  const now = new Date();
  const columns = Array.from({ length: months }, (_, i) => new Date(now.getFullYear(), now.getMonth() + offset + i, 1));
  const currency = deals?.[0]?.value.currency ?? 'PKR';

  const onDragEnd = async (e: DragEndEvent) => {
    setActive(null);
    const deal = deals?.find((d) => d.id === String(e.active.id)); const month = e.over ? String(e.over.id) : null;
    if (!deal || !month || !deals || !can('deals:update') || deal.expectedCloseDate?.startsWith(month)) return;
    const [y, m] = month.split('-').map(Number) as [number, number];
    const day = Math.min(Number(deal.expectedCloseDate?.slice(8, 10) ?? 1), new Date(y, m, 0).getDate());
    const expectedCloseDate = `${month}-${String(day).padStart(2, '0')}`;
    const before = deals;
    setDeals(deals.map((d) => (d.id === deal.id ? { ...d, expectedCloseDate } : d)));
    try { await patch(`/deals/${deal.id}`, { expectedCloseDate }); await load(); } catch (err) { setDeals(before); setError(err); }
  };

  if (!deals) return <Loading />;
  const undated = deals.filter((d) => d.status === 'open' && !d.expectedCloseDate).length;
  const dragged = deals.find((d) => d.id === active);
  return (
    <>
      <ErrorBox error={error} />
      {undated > 0 && <div className="muted" style={{ marginBottom: 8 }}>{undated} open deal{undated === 1 ? ' has' : 's have'} no expected close date, so {undated === 1 ? 'it is' : 'they are'} not shown here.</div>}
      <DndContext sensors={sensors} onDragStart={(e) => setActive(String(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
        <div className={`forecast updating ${loading && !active ? 'on' : ''}`} aria-busy={loading} style={{ gridTemplateColumns: `repeat(${months}, minmax(220px, 1fr))` }}>
          {columns.map((c) => {
            const key = monthKey(c); const list = deals.filter((d) => d.expectedCloseDate?.startsWith(key));
            const weighted: Sums = {}; const won: Sums = {}; const total: Sums = {};
            for (const d of list.filter((x) => x.status !== 'lost')) {
              const v = d.status === 'won' ? d.value.amount : (d.value.amount * chance(d)) / 100;
              add(d.status === 'won' ? won : weighted, d.value.currency, v); add(total, d.value.currency, v);
            }
            return (
              <Month key={key} id={key} weighted={weighted} won={won} total={total} currency={currency}
                label={c.toLocaleDateString(undefined, c.getFullYear() === now.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' })}>
                {list.map((d) => <div key={d.id} className="fcard">{renderCard(card(d), d.contactId ? people[d.contactId] : undefined)}
                  <span className={`fbar ${d.status === 'open' ? '' : d.status}`} style={{ width: `${d.status === 'open' ? chance(d) : 100}%` }} title={d.status === 'open' ? `${chance(d)}% chance` : d.status === 'won' ? 'Won' : 'Lost'} /></div>)}
              </Month>
            );
          })}
        </div>
        <DragOverlay>{dragged ? renderCard(card(dragged), dragged.contactId ? people[dragged.contactId] : undefined, true) : null}</DragOverlay>
      </DndContext>
    </>
  );
}
