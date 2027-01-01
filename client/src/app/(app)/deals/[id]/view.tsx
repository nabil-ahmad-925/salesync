'use client';
import { go } from '@/lib/nav';
import { ask, notify } from '@/lib/feedback';
import { EditDealModal, type DealFull } from '@/components/deals/EditDeal';
import { currencyOptions } from '@/lib/currency';
import { useState } from 'react';
import { get, patch, post, del } from '@/lib/api/client';
import { getAll } from '@/components/deals/names';
import { useFetch, useRouteId } from '@/lib/hooks';
import { Badge, Button, DetailLink, ErrorBox, Field, Loading, Modal, Saving, dateOnly, money, useAction } from '@/components/ui';
import { Pop, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Followers, Layout, Line, KV, Section } from '@/components/Detail';
import { useRef_, type PipelineFull } from '@/components/Ref';
import { RecordTabs } from '@/components/RecordTabs';
import { RecordPicker } from '@/components/RecordPicker';
import { OwnerPick, Stamps } from '@/components/contacts/record';
import type { Deal } from '@shared/types/deal';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';

interface Project { id: string; title: string; linkedDealIds: string[]; version: number }
type Editing = 'deal' | 'contact' | 'organization' | 'project' | 'lost' | null;
const daysIn = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
const click = (fn: () => void) => (e: React.MouseEvent) => { e.preventDefault(); fn(); };

export default function DealView() {
  const id = useRouteId(); const { can, me } = useMe(); const ref = useRef_(); const a = useAction();
  const { data: d, error, reload } = useFetch(() => (id ? get<DealFull>(`/deals/${id}`) : Promise.resolve(undefined)), [id]);
  const projects = useFetch(() => (can('projects:read') ? getAll<Project>('/projects') : Promise.resolve({ items: [] as Project[] })), [can('projects:read')]);
  const [editing, setEditing] = useState<Editing>(null); const [history, setHistory] = useState(0);
  useCrumbs('Deals', d?.title ?? '…');
  if (error) return <ErrorBox error={error} />;
  if (!d) return <Loading />;
  const stages = d.pipeline?.stages ?? []; const curIdx = stages.findIndex((s) => s.id === d.stageId);
  const refresh = async () => { await Promise.all([reload(), projects.reload()]); setHistory((n) => n + 1); };
  const act = (fn: () => Promise<unknown>) => a.run(async () => { await fn(); await refresh(); });
  const writable = can('deals:update');
  const prob = d.pipeline?.dealProbabilityEnabled ? (d.probability ?? stages[curIdx]?.probability ?? null) : null;
  const linkedProjects = (projects.data?.items ?? []).filter((p) => p.linkedDealIds.includes(d.id));
  const move = (pipelineId: string, stageId: string) => act(() => post(`/deals/${d.id}/move`, { stageId, pipelineId: pipelineId === d.pipelineId ? undefined : pipelineId }));
  const winWithProject = () => act(async () => {
    await post(`/deals/${d.id}/won`);
    const column = (await get<{ columns: { id: string }[] }>('/project-board')).columns[0];
    if (!column) throw new Error('The deal is won, but there is no project column yet. Add one under Projects, then add the project from this deal.');
    await post('/projects', { title: d.title, columnId: column.id, linkedDealIds: [d.id] });
  });
  const open = d.status === 'open';
  return (
    <>
      <div className="detail-head">
        <h1>{d.title}</h1><Saving on={a.busy} />
        <OwnerPick ownerId={d.ownerId} canEdit={writable} onChange={(ownerId) => act(() => patch(`/deals/${d.id}`, { ownerId }))} />
        <Followers ids={d.followerIds} canEdit={writable} onChange={(next) => act(() => patch(`/deals/${d.id}`, { followerIds: next }))} />
        {writable && open && <>
          <div className="split green"><Button variant="ok" busy={a.busy} onClick={() => act(() => post(`/deals/${d.id}/won`))}>Won</Button>
            {can('projects:create') && <Pop trigger={(t) => <Button variant="ok" aria-label="More ways to win" disabled={a.busy} onClick={t}><Icon name="chevronDown" size={14} /></Button>}>
              <button onClick={winWithProject}><Icon name="projects" size={16} /> Won and create a project</button>
            </Pop>}</div>
          <Button variant="danger" disabled={a.busy} onClick={() => setEditing('lost')}>Lost</Button></>}
        {writable && !open && <><Badge color={d.status === 'won' ? '#1f8a3c' : '#d8452f'}>{d.status === 'won' ? 'Won' : 'Lost'}</Badge><Button busy={a.busy} onClick={() => act(() => post(`/deals/${d.id}/reopen`))}>Reopen</Button></>}
        <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More actions"><Icon name="more" size={18} /></button>}>
          {writable && <button onClick={() => setEditing('deal')}><Icon name="pencil" size={16} /> Edit deal</button>}
          {(can('deals:delete') || (can('deals:delete_own') && d.ownerId === me.user.id)) && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (await ask('Delete this deal?')) await a.run(async () => { await del(`/deals/${d.id}`); notify('The deal was deleted.'); go('/deals/'); }); }}><Icon name="trash" size={16} /> Delete deal</button>}
        </Pop>
      </div>
      <ErrorBox error={a.error} />
      <div className="stagebar" role="group" aria-label="Stage">
        {stages.map((s, i) => <button type="button" key={s.id} aria-current={i === curIdx ? 'step' : undefined} disabled={a.busy || !writable || !open || i === curIdx} className={i < curIdx ? 'done' : i === curIdx ? 'cur' : ''} onClick={() => void move(d.pipelineId, s.id)} title={i === curIdx ? `${days(daysIn(d.stageChangedAt))} in this stage` : `Move to ${s.name}`}>{i === curIdx ? `${days(daysIn(d.stageChangedAt))} · ${s.name}` : s.name}</button>)}</div>
      <div className="crumbline"><a href="/deals/">{d.pipeline?.name}</a> <span className="muted">→</span>
        {writable && open ? <Pop align="left" trigger={(t) => <button className="linkish" disabled={a.busy} onClick={t} aria-label="Change pipeline or stage">{stages[curIdx]?.name}</button>}>
          <div style={{ minWidth: 220, maxHeight: 320, overflow: 'auto' }}>{ref.pipelines.map((p) => <div key={p.id}><div className="menuhead">{p.name}</div>
            {p.stages.map((s) => <button key={s.id} disabled={s.id === d.stageId} onClick={() => move(p.id, s.id)}>{s.name}{s.id === d.stageId && <Icon name="check" size={15} />}</button>)}</div>)}</div>
        </Pop> : <span>{stages[curIdx]?.name}</span>}
        {prob !== null && <span className="muted"> · {prob}% probability</span>}</div>
      {d.status === 'lost' && d.lostReason && <div className="err">Lost: {d.lostReason}</div>}
      <Layout
        left={<>
          <Section title="Summary" tools={writable && <Pop trigger={(t) => <button className="tbtn" style={{ padding: 2 }} onClick={t} aria-label="Summary actions"><Icon name="more" size={17} /></button>}><button onClick={() => setEditing('deal')}><Icon name="pencil" size={16} /> Edit deal</button></Pop>}>
            <Line icon="dollar"><span style={{ fontSize: 18 }}>{money(d.value)}</span></Line>
            <Line icon="org" action={d.organization && writable ? <button className="tbtn" style={{ padding: 2 }} aria-label="Change organization" onClick={() => setEditing('organization')}><Icon name="pencil" size={15} /></button> : null}>
              {d.organization ? <DetailLink kind="organizations" id={d.organization.id}>{d.organization.name}</DetailLink> : writable ? <a href="#" onClick={click(() => setEditing('organization'))}>Link an organization</a> : <span className="muted">No organization</span>}</Line>
            <Line icon="contact" action={writable ? <a href="#" onClick={click(() => document.getElementById('participants')?.scrollIntoView({ behavior: 'smooth' }))}>+ Participants</a> : null}>
              {d.contact ? <><DetailLink kind="contacts" id={d.contact.id}>{d.contact.name}</DetailLink>{writable && <button className="tbtn" style={{ padding: 2 }} aria-label="Change contact person" onClick={() => setEditing('contact')}><Icon name="pencil" size={15} /></button>}</>
                : writable ? <a href="#" onClick={click(() => setEditing('contact'))}>Link a person</a> : <span className="muted">No person</span>}</Line>
            <Line icon="note">{d.labelIds.length ? d.labelIds.map((l) => { const x = ref.labels.find((y) => y.id === l); return x ? <Badge key={l} color={x.color}>{x.name}</Badge> : null; }) : writable ? <button className="linkish" onClick={() => setEditing('deal')}>Add labels</button> : <span className="muted">No labels</span>}</Line>
            <Line icon="flag">{d.expectedCloseDate ? <>Expected close {dateOnly(d.expectedCloseDate)}</> : writable ? <button className="linkish" onClick={() => setEditing('deal')}>Set expected close date</button> : <span className="muted">No expected close date</span>}</Line>
            {projects.loading && !projects.data && can('projects:read') && <Loading small label="Loading projects…" />}
            {linkedProjects.map((p) => <Line key={p.id} icon="projects"><a href="/projects/">{p.title}</a></Line>)}
            {can('projects:create') && <button className="linkish addline" onClick={() => setEditing('project')}><Icon name="plus" size={15} /> Project</button>}
          </Section>
          <Section title="Details">
            <KV k="Pipeline">{d.pipeline?.name}</KV><KV k="Stage">{stages[curIdx]?.name}</KV>
            {d.pipeline?.dealProbabilityEnabled && <KV k="Probability">{prob !== null ? `${prob}%` : '–'}{d.probability !== null && <span className="muted"> (set on this deal)</span>}</KV>}
          </Section>
          <Section title="Source">
            <KV k="Source origin">{d.originLead ? 'Converted from a lead' : d.sourceOrigin === 'manual' ? 'Manually created' : d.sourceOrigin}</KV><KV k="Source channel">{ref.channels.find((c) => c.id === d.sourceChannelId)?.name ?? '–'}</KV><KV k="Source channel ID">{d.sourceChannelRef ?? '–'}</KV>
            {d.originLead && <KV k="Original lead"><a href={`/leads/${d.originLead.id}/`}>View original lead ↗</a></KV>}
          </Section>
          <Section title="Person">{d.contact ? <>
            <Line icon="contact"><DetailLink kind="contacts" id={d.contact.id}>{d.contact.name}</DetailLink></Line>
            {can('contacts:read') && <><KV k="Labels">{d.contact.labelIds.map((l) => ref.labels.find((y) => y.id === l)?.name).filter(Boolean).join(', ') || '–'}</KV>
            <KV k="Phone">{d.contact.phones.length ? d.contact.phones.map((p) => <div key={p.value}><a href={`tel:${p.value}`}>{p.value}</a> <span className="muted">({p.label})</span></div>) : '–'}</KV>
            <KV k="Email">{d.contact.emails.length ? d.contact.emails.map((e) => <div key={e.value}><a href={`mailto:${e.value}`}>{e.value}</a> <span className="muted">({e.label})</span></div>) : '–'}</KV>
            <KV k="First name">{d.contact.firstName}</KV><KV k="Last name">{d.contact.lastName || '–'}</KV></>}
          </> : <span className="muted">No linked person</span>}</Section>
          <Section title="Organization">{d.organization ? <><Line icon="org"><DetailLink kind="organizations" id={d.organization.id}>{d.organization.name}</DetailLink></Line></> : <span className="muted">No linked organization</span>}</Section>
          <div id="participants"><Section title="Participants" count={d.participants.length}>
            {d.participants.map((p) => <Line key={p.id} icon="contact" action={writable ? <a href="#" onClick={click(() => void act(() => patch(`/deals/${d.id}`, { participantIds: d.participantIds.filter((x) => x !== p.id) })))} aria-label={`Remove ${p.name}`}>Remove</a> : null}><DetailLink kind="contacts" id={p.id}>{p.name}</DetailLink></Line>)}
            {writable && <RecordPicker label="Add participant" kind="contacts" value={null} onChange={(v) => v && v.id !== d.contactId && !d.participantIds.includes(v.id) && act(() => patch(`/deals/${d.id}`, { participantIds: [...d.participantIds, v.id] }))} />}
          </Section></div>
          <Section title="Overview" tools={<button className="tbtn" style={{ padding: 2 }} aria-label="Refresh" disabled={a.busy} onClick={() => void a.run(refresh)}><Icon name="refresh" size={16} /></button>}>
            <KV k="Deal age">{days(daysIn(d.createdAt))}</KV>
            <KV k="Inactive">{d.lastActivityAt ? days(daysIn(d.lastActivityAt)) : 'No activity yet'}</KV>
            <KV k="In this stage">{days(daysIn(d.stageChangedAt))}</KV>
            <KV k="Activities">{d.totalActivities} total · {d.doneActivities} done · {d.undoneActivities} to do</KV>
            <KV k="Emails">{d.emailMessagesCount}</KV>
          </Section>
          <Stamps updatedAt={d.updatedAt} createdAt={d.createdAt} />
        </>}
        right={<RecordTabs key={history} kind="deal" id={d.id} dealId={d.id} contactId={d.contactId} organizationId={d.organizationId} onChanged={reload} related={{ contact: d.contact?.name, organization: d.organization?.name }} />}
      />
      {editing === 'lost' && <LostModal onClose={() => setEditing(null)} onLost={(reason) => { setEditing(null); void act(() => post(`/deals/${d.id}/lost`, { reason })); }} />}
      {editing === 'deal' && <EditDealModal deal={d} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void refresh(); }} />}
      {(editing === 'contact' || editing === 'organization') && <LinkModal deal={d} kind={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void refresh(); }} />}
      {editing === 'project' && <ProjectModal deal={d} others={(projects.data?.items ?? []).filter((p) => !p.linkedDealIds.includes(d.id))} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void refresh(); }} />}
    </>
  );
}

function LostModal({ onClose, onLost }: { onClose: () => void; onLost: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return <Modal title="Mark deal as lost" onClose={onClose}><Field label="Lost reason"><textarea value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field><div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="danger" onClick={() => onLost(reason)}>Mark as lost</Button></div></Modal>;
}

function LinkModal({ deal, kind, onClose, onSaved }: { deal: DealFull; kind: 'contact' | 'organization'; onClose: () => void; onSaved: () => void }) {
  const a = useAction(); const current = kind === 'contact' ? deal.contact : deal.organization;
  const [value, setValue] = useState<{ id: string; name: string } | null>(current ? { id: current.id, name: current.name } : null);
  const label = kind === 'contact' ? 'Contact person' : 'Organization';
  return <Modal title={`Change ${label.toLowerCase()}`} onClose={onClose}>
    <ErrorBox error={a.error} />
    <RecordPicker label={label} kind={kind === 'contact' ? 'contacts' : 'organizations'} value={value} onChange={setValue} />
    <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} onClick={() => a.run(async () => {
      await patch(`/deals/${deal.id}`, { [kind === 'contact' ? 'contactId' : 'organizationId']: value?.id ?? null, version: deal.version });
      onSaved();
    })}>Save</Button></div>
  </Modal>;
}

function ProjectModal({ deal, others, onClose, onSaved }: { deal: DealFull; others: Project[]; onClose: () => void; onSaved: () => void }) {
  const a = useAction(); const columns = useFetch(() => get<{ columns: { id: string; name: string }[] }>('/project-board').then((r) => r.columns), []);
  const [existing, setExisting] = useState(''); const [title, setTitle] = useState(deal.title); const [columnId, setColumn] = useState('');
  const column = columnId || columns.data?.[0]?.id || '';
  return <Modal title="Add a project" onClose={onClose}>
    <ErrorBox error={a.error ?? columns.error} />
    {others.length > 0 && <Field label="Link an existing project"><select aria-label="Existing project" value={existing} onChange={(e) => setExisting(e.target.value)}><option value="">No, create a new one</option>{others.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></Field>}
    {!existing && (columns.loading && !columns.data ? <Loading small label="Loading project columns…" /> : columns.data && columns.data.length === 0 ? <p className="muted">There is no project column yet. Add one under <a href="/projects/">Projects</a> first.</p> : <>
      <Field label="Project title"><input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label="Column"><select aria-label="Column" value={column} onChange={(e) => setColumn(e.target.value)}>{columns.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field></>)}
    <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!existing && (!title.trim() || !column)} onClick={() => a.run(async () => {
      const p = others.find((x) => x.id === existing);
      if (p) await patch(`/projects/${p.id}`, { linkedDealIds: [...p.linkedDealIds, deal.id], version: p.version });
      else await post('/projects', { title: title.trim(), columnId: column, linkedDealIds: [deal.id] });
      onSaved();
    })}>Save</Button></div>
  </Modal>;
}
