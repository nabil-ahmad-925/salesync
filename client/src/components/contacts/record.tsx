'use client';
import { useState } from 'react';
import { get, patch, type Page } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { Avatar, Button, ErrorBox, Field, Modal, dateOnly, dateTime, money, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Section } from '@/components/Detail';
import { useRef_ } from '@/components/Ref';
import { DealForm } from '@/app/(app)/deals/page';
import type { Activity } from '@shared/types/activity';
import type { Deal } from '@shared/types/deal';

/** The record's owner, changeable from the header. */
export function OwnerPick({ ownerId, canEdit, onChange }: { ownerId: string; canEdit: boolean; onChange: (id: string) => void }) {
  const { users } = useRef_(); const owner = users.find((u) => u.id === ownerId);
  return <div className="owner"><Avatar name={owner?.name} /><div>
    {canEdit ? <select className="ownersel" aria-label="Owner" value={ownerId} onChange={(e) => onChange(e.target.value)}>
      {!owner && <option value={ownerId}>Deactivated user</option>}{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select> : <div className="n">{owner?.name}</div>}
    <div className="r">Owner</div></div></div>;
}

export type LinkedDeal = Deal & { linkedBy?: 'direct' | 'participant' };
type LinkType = 'all' | 'direct' | 'participant';

/** Open deals as cards showing how far along the pipeline each one is; "See all deals" adds the closed ones. */
export function DealsSection({ deals, error, linkType, onLinkType, preset, onChanged }: {
  deals: LinkedDeal[] | undefined; error: unknown; linkType?: LinkType; onLinkType?: (t: LinkType) => void;
  preset: { contact?: { id: string; name: string }; org?: { id: string; name: string } }; onChanged: () => void;
}) {
  const { can } = useMe(); const { pipelines } = useRef_(); const [all, setAll] = useState(false); const [adding, setAdding] = useState(false);
  const list = deals ?? []; const open = list.filter((d) => d.status === 'open'); const shown = all ? list : open;
  return <>
    <Section title="Deals" count={list.length} tools={can('deals:create') && <button className="btn ghost sm" aria-label="Add deal" onClick={() => setAdding(true)}><Icon name="plus" size={16} /></button>}>
      <ErrorBox error={error} />
      {all && onLinkType && <div className="filters" role="tablist" aria-label="Linked deal type">
        {([['all', 'All'], ['direct', 'Linked directly'], ['participant', 'Linked through participants']] as const).map(([v, l]) =>
          <button key={v} role="tab" aria-selected={linkType === v} className={linkType === v ? 'on' : ''} onClick={() => onLinkType(v)}>{l}</button>)}
      </div>}
      {!all && <div className="muted" style={{ marginBottom: 6 }}>Open deals ({open.length})</div>}
      {shown.map((d) => {
        const stages = [...(pipelines.find((p) => p.id === d.pipelineId)?.stages ?? [])].sort((a, b) => a.order - b.order);
        const at = stages.findIndex((s) => s.id === d.stageId);
        return <a key={d.id} className="dealcard" href={`/deals/${d.id}/`}>
          <div>{d.title}</div>
          <div className="muted">{money(d.value)}{d.status !== 'open' && <> · {d.status === 'won' ? 'Won' : 'Lost'}</>}{d.expectedCloseDate && <> · closes {dateOnly(d.expectedCloseDate)}</>}</div>
          {stages.length > 0 && <div className="stagebar" title={stages[at]?.name}>{stages.map((s, i) => <span key={s.id} className={i <= at ? 'on' : ''} />)}</div>}
        </a>;
      })}
      {deals && shown.length === 0 && <span className="muted">No {all ? '' : 'open '}deals</span>}
      <div style={{ marginTop: 8 }}><Button small onClick={() => { if (all) onLinkType?.('all'); setAll(!all); }}>{all ? 'Show open deals' : 'See all deals'}</Button></div>
    </Section>
    {adding && <DealForm pipelineId={pipelines[0]?.id ?? ''} initial={preset} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); onChanged(); }} />}
  </>;
}

interface LinkProject { id: string; title: string; linkedDealIds: string[]; version: number; completedOn: string | null }

/** Projects reach a person or organization through its deals: a project is linked to deals, not to the record itself. */
export function ProjectsSection({ deals }: { deals: LinkedDeal[] }) {
  const { can } = useMe(); const a = useAction(); const [linking, setLinking] = useState(false); const [projectId, setProject] = useState(''); const [dealId, setDeal] = useState('');
  const projects = useFetch(() => (can('projects:read') ? get<Page<LinkProject>>('/projects', { limit: 100 }) : Promise.resolve({ items: [] as LinkProject[] })), [can('projects:read')]);
  if (!can('projects:read')) return null;
  const ids = new Set(deals.map((d) => d.id));
  const linked = (projects.data?.items ?? []).filter((p) => p.linkedDealIds.some((d) => ids.has(d)));
  const rest = (projects.data?.items ?? []).filter((p) => !linked.includes(p));
  const link = () => a.run(async () => {
    const p = rest.find((x) => x.id === projectId)!;
    await patch(`/projects/${p.id}`, { linkedDealIds: [...p.linkedDealIds, dealId || deals[0]!.id], version: p.version });
    setLinking(false); setProject(''); await projects.reload();
  });
  return <Section title="Projects" count={linked.length}>
    <ErrorBox error={projects.error} />
    {linked.map((p) => <div key={p.id} className="rowline"><span className="ico"><Icon name="projects" size={18} /></span><a href="/projects/">{p.title}</a>{p.completedOn && <span className="go muted">Done</span>}</div>)}
    {(can('projects:create') || can('projects:update')) && (deals.length ? <button className="linkish addline" onClick={() => setLinking(true)}><Icon name="link" size={15} /> Link project</button>
      : <div className="muted">Add a deal first: projects are linked through deals.</div>)}
    {linking && <Modal title="Link project" onClose={() => setLinking(false)}>
      <ErrorBox error={a.error} />
      <Field label="Project"><select aria-label="Project" value={projectId} onChange={(e) => setProject(e.target.value)}><option value="">Choose a project</option>{rest.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></Field>
      <Field label="Through deal"><select aria-label="Through deal" value={dealId || deals[0]?.id} onChange={(e) => setDeal(e.target.value)}>{deals.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select></Field>
      <div className="actions"><Button onClick={() => setLinking(false)}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!projectId} onClick={link}>Save</Button></div>
    </Modal>}
  </Section>;
}

const BAR = ['#ffd24a', '#ffdd73', '#9db8ef', '#c4b5f0', '#a8dcb5', '#f5b3b3'];
function Share({ title, rows }: { title: string; rows: [string, number][] }) {
  const total = rows.reduce((n, r) => n + r[1], 0);
  if (!total) return null;
  return <div className="share"><div>{title}</div>
    <div className="sharebar">{rows.map(([k, n], i) => <span key={k} title={k} style={{ width: `${(n / total) * 100}%`, background: BAR[i % BAR.length] }} />)}</div>
    {rows.map(([k, n]) => <div key={k} className="sharerow"><span>{k}</span><span>{n}</span><span>{Math.round((n / total) * 100)}%</span></div>)}
  </div>;
}

/** What has been happening with this record, worked out from its activities. */
export function Overview({ activities, createdAt, lastActivityAt }: { activities: Activity[]; createdAt: string; lastActivityAt: string | null }) {
  const { users } = useRef_();
  const count = (key: (a: Activity) => string): [string, number][] => {
    const m = new Map<string, number>(); for (const a of activities) m.set(key(a), (m.get(key(a)) ?? 0) + 1);
    return [...m].sort((x, y) => y[1] - x[1]).slice(0, 5);
  };
  const since = Math.max(0, Math.floor((Date.now() - Date.parse(lastActivityAt ?? createdAt)) / 86_400_000));
  return <Section title="Overview">
    <Share title="Top activities" rows={count((a) => a.type[0]!.toUpperCase() + a.type.slice(1))} />
    <Share title="Most active users" rows={count((a) => users.find((u) => u.id === a.ownerId)?.name ?? 'Someone')} />
    <div className="sharerow two"><span>Inactive (days)</span><span>{since}</span></div>
    <div className="sharerow two"><span>Created</span><span>{dateOnly(createdAt)}</span></div>
  </Section>;
}

export const Stamps = ({ updatedAt, createdAt }: { updatedAt: string; createdAt: string }) =>
  <div className="stamps">Updated: {dateTime(updatedAt)}<br />Created: {dateTime(createdAt)}</div>;

