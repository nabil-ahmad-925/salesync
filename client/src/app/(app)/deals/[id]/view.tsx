'use client';
import { useState } from 'react';
import { get, patch, post, del } from '@/lib/api/client';
import { useFetch, useRouteId } from '@/lib/hooks';
import { Avatar, Badge, Button, DetailLink, ErrorBox, Field, Loading, Modal, dateOnly, money, useAction } from '@/components/ui';
import { Pop, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Followers, Layout, Line, KV, Section } from '@/components/Detail';
import { useRef_, type PipelineFull } from '@/components/Ref';
import { RecordTabs } from '@/components/RecordTabs';
import { RecordPicker } from '@/components/RecordPicker';
import type { Deal } from '@shared/types/deal';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';

type DealFull = Deal & { contact: Contact | null; organization: Organization | null; participants: Contact[]; owner: { id: string; name: string } | null; originLead: { id: string; title: string } | null; pipeline: PipelineFull | null };
const daysIn = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));

export default function DealView() {
  const id = useRouteId(); const { can, me } = useMe(); const ref = useRef_(); const a = useAction();
  const { data: d, error, reload } = useFetch(() => (id ? get<DealFull>(`/deals/${id}`) : Promise.resolve(undefined)), [id]);
  const [lost, setLost] = useState(false); const [edit, setEdit] = useState(false);
  useCrumbs('Deals');
  if (error) return <ErrorBox error={error} />;
  if (!d) return <Loading />;
  const stages = d.pipeline?.stages ?? []; const curIdx = stages.findIndex((s) => s.id === d.stageId);
  const act = (fn: () => Promise<unknown>) => a.run(async () => { await fn(); await reload(); });
  const writable = can('deals:write');
  const prob = d.pipeline?.dealProbabilityEnabled ? (d.probability ?? stages[curIdx]?.probability ?? null) : null;
  return (
    <>
      <div className="detail-head">
        <h1>{d.title}</h1>
        <div className="owner"><Avatar name={d.owner?.name} /><div><div className="n">{d.owner?.name}</div><div className="r">Owner</div></div></div>
        <Followers ids={d.followerIds} canEdit={writable} onChange={(next) => act(() => patch(`/deals/${d.id}`, { followerIds: next }))} />
        {writable && d.status === 'open' && <><Button variant="ok" onClick={() => act(() => post(`/deals/${d.id}/won`))}>Won</Button><Button variant="danger" onClick={() => setLost(true)}>Lost</Button></>}
        {writable && d.status !== 'open' && <><Badge color={d.status === 'won' ? '#1f8a3c' : '#d8452f'}>{d.status}</Badge><Button onClick={() => act(() => post(`/deals/${d.id}/reopen`))}>Reopen</Button></>}
        <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More actions"><Icon name="more" size={18} /></button>}>
          {writable && <button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit deal</button>}
          {(can('deals:delete') || (can('deals:delete_own') && d.ownerId === me.user.id)) && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (confirm('Delete this deal?')) { await del(`/deals/${d.id}`); window.location.href = '/deals/'; } }}><Icon name="trash" size={16} /> Delete deal</button>}
        </Pop>
      </div>
      <ErrorBox error={a.error} />
      <div className="stagebar" role="group" aria-label="Stage">
        {stages.map((s, i) => <div key={s.id} className={i < curIdx ? 'done' : i === curIdx ? 'cur' : ''} onClick={() => writable && d.status === 'open' && i !== curIdx && act(() => post(`/deals/${d.id}/move`, { stageId: s.id }))} title={i === curIdx ? `${daysIn(d.stageChangedAt)} days in this stage` : `Move to ${s.name}`}>{i === curIdx ? `${daysIn(d.stageChangedAt)} days · ${s.name}` : s.name}</div>)}</div>
      <div style={{ fontSize: 13, marginBottom: 6 }}><a href="/deals/">{d.pipeline?.name}</a> <span className="muted">→</span> <a href="/deals/">{stages[curIdx]?.name}</a>{prob !== null && <span className="muted"> · {prob}% probability</span>}</div>
      {d.status === 'lost' && d.lostReason && <div className="err">Lost: {d.lostReason}</div>}
      <Layout
        left={<>
          <Section title="Summary" tools={writable && <Pop trigger={(t) => <button className="tbtn" style={{ padding: 2 }} onClick={t} aria-label="Summary actions"><Icon name="more" size={17} /></button>}><button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit deal</button></Pop>}>
            <Line icon="dollar"><span style={{ fontSize: 18 }}>{money(d.value)}</span></Line>
            {d.organization && <Line icon="org" action={`${d.contact ? 1 : 0} linked contact`}><DetailLink kind="organizations" id={d.organization.id}>{d.organization.name}</DetailLink></Line>}
            {d.contact && <Line icon="contact" action={writable && <a href="#" onClick={(e) => { e.preventDefault(); document.getElementById('add-participant')?.scrollIntoView({ behavior: 'smooth' }); }}>+ Participants</a>}><DetailLink kind="contacts" id={d.contact.id}>{d.contact.name}</DetailLink></Line>}
            <Line icon="note">{d.labelIds.length ? d.labelIds.map((l) => { const x = ref.labels.find((y) => y.id === l); return x ? <Badge key={l} color={x.color}>{x.name}</Badge> : null; }) : <a href="#" onClick={(e) => { e.preventDefault(); setEdit(true); }}>Add labels</a>}</Line>
            <Line icon="flag">{d.expectedCloseDate ? <>Expected close {dateOnly(d.expectedCloseDate)}</> : <a href="#" onClick={(e) => { e.preventDefault(); setEdit(true); }}>Set expected close date</a>}</Line>
          </Section>
          <Section title="Details" defaultOpen={false}>
            <KV k="Pipeline">{d.pipeline?.name}</KV><KV k="Stage">{stages[curIdx]?.name}</KV><KV k="Owner">{d.owner?.name}</KV>
            {d.pipeline?.dealProbabilityEnabled && <KV k="Probability">{prob !== null ? `${prob}%` : '–'}{d.probability !== null && <span className="muted"> (set on this deal)</span>}</KV>}
            <KV k="Created">{dateOnly(d.createdAt)}</KV><KV k="Activities">{d.doneActivities} done, {d.undoneActivities} to do</KV><KV k="Emails">{d.emailMessagesCount}</KV>
          </Section>
          <Section title="Source" tools={<Icon name="info" size={16} />}>
            <KV k="Source origin">{d.originLead ? 'Converted from a lead' : d.sourceOrigin === 'manual' ? 'Manually created' : d.sourceOrigin}</KV><KV k="Source channel">{ref.channels.find((c) => c.id === d.sourceChannelId)?.name ?? '–'}</KV><KV k="Source channel ID">{d.sourceChannelRef ?? '–'}</KV>
            {d.originLead && <KV k="Original lead"><a href={`/leads/${d.originLead.id}/`}>View original lead ↗</a></KV>}
          </Section>
          <Section title="Contact" defaultOpen={false}>{d.contact ? <><Line icon="contact"><DetailLink kind="contacts" id={d.contact.id}>{d.contact.name}</DetailLink></Line>{d.contact.emails[0] && <Line icon="mail">{d.contact.emails[0].value}</Line>}{d.contact.phones[0] && <Line icon="phone">{d.contact.phones[0].value}</Line>}</> : <span className="muted">No linked contact</span>}</Section>
          <Section title="Participants" count={d.participants.length} tools={writable && <Icon name="plus" size={16} />} defaultOpen={false}>
            {d.participants.map((p) => <Line key={p.id} icon="contact" action={writable && <a href="#" onClick={(e) => { e.preventDefault(); void act(() => patch(`/deals/${d.id}`, { participantIds: d.participantIds.filter((x) => x !== p.id) })); }} aria-label={`Remove ${p.name}`}>Remove</a>}><DetailLink kind="contacts" id={p.id}>{p.name}</DetailLink></Line>)}
            <div id="add-participant">{writable && <RecordPicker label="Add participant" kind="contacts" value={null} onChange={(v) => v && act(() => patch(`/deals/${d.id}`, { participantIds: [...d.participantIds, v.id] }))} />}</div>
          </Section>
          <Section title="Organization" defaultOpen={false}>{d.organization ? <Line icon="org"><DetailLink kind="organizations" id={d.organization.id}>{d.organization.name}</DetailLink></Line> : <span className="muted">None</span>}</Section>
          <Section title="Overview" defaultOpen={false} tools={<button className="tbtn" style={{ padding: 2 }} aria-label="Refresh" onClick={() => void reload()}><Icon name="refresh" size={16} /></button>}>
            <KV k="Deal age">{daysIn(d.createdAt)} day{daysIn(d.createdAt) === 1 ? '' : 's'}</KV>
            <KV k="Inactive">{d.lastActivityAt ? `${daysIn(d.lastActivityAt)} days` : 'No activity yet'}</KV>
            <KV k="In this stage">{daysIn(d.stageChangedAt)} days</KV>
            <KV k="Activities">{d.totalActivities} total · {d.doneActivities} done · {d.undoneActivities} to do</KV>
            <KV k="Emails">{d.emailMessagesCount}</KV>
          </Section>
        </>}
        right={<RecordTabs kind="deal" id={d.id} dealId={d.id} contactId={d.contactId} organizationId={d.organizationId} onChanged={reload} />}
      />
      {lost && <LostModal onClose={() => setLost(false)} onLost={(reason) => { setLost(false); void act(() => post(`/deals/${d.id}/lost`, { reason })); }} />}
      {edit && <EditModal deal={d} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
    </>
  );
}

function LostModal({ onClose, onLost }: { onClose: () => void; onLost: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return <Modal title="Mark deal as lost" onClose={onClose}><Field label="Lost reason"><textarea value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field><div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="danger" onClick={() => onLost(reason)}>Mark as lost</Button></div></Modal>;
}
function EditModal({ deal, onClose, onSaved }: { deal: DealFull; onClose: () => void; onSaved: () => void }) {
  const ref = useRef_(); const a = useAction();
  const [f, setF] = useState({ title: deal.title, amount: String(deal.value.amount), currency: deal.value.currency, expectedCloseDate: deal.expectedCloseDate ?? '', ownerId: deal.ownerId, sourceChannelId: deal.sourceChannelId ?? '', labelIds: deal.labelIds, probability: deal.probability === null ? '' : String(deal.probability) });
  return (
    <Modal title="Edit deal" onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="row"><Field label="Value"><input type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field><Field label="Currency"><input maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field></div>
      <div className="row"><Field label="Owner"><select value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}>{ref.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Expected close"><input type="date" value={f.expectedCloseDate} onChange={(e) => setF({ ...f, expectedCloseDate: e.target.value })} /></Field></div>
      {deal.pipeline?.dealProbabilityEnabled && <Field label="Probability % (blank = use the stage's)"><input type="number" min={0} max={100} value={f.probability} onChange={(e) => setF({ ...f, probability: e.target.value })} /></Field>}
      <Field label="Source channel"><select value={f.sourceChannelId} onChange={(e) => setF({ ...f, sourceChannelId: e.target.value })}><option value="">–</option>{ref.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Labels"><div className="chips">{ref.labels.filter((l) => l.entityTypes.includes('deal')).map((l) => <label key={l.id} className="chip"><input type="checkbox" checked={f.labelIds.includes(l.id)} onChange={(e) => setF({ ...f, labelIds: e.target.checked ? [...f.labelIds, l.id] : f.labelIds.filter((x) => x !== l.id) })} /> {l.name}</label>)}</div></Field>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.title.trim()} onClick={() => a.run(async () => {
                                                                                                                      
        await patch(`/deals/${deal.id}`, { title: f.title, value: { amount: Number(f.amount), currency: f.currency }, ownerId: f.ownerId, expectedCloseDate: f.expectedCloseDate || null, sourceChannelId: f.sourceChannelId || null, labelIds: f.labelIds, probability: f.probability === '' ? null : Number(f.probability), version: deal.version });
        onSaved();
      })}>Save</Button></div>
    </Modal>
  );
}
