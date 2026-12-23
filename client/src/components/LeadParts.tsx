'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { get, post, del } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { Badge, Button, DetailLink, ErrorBox, Field, Modal, dateOnly, money, useAction } from './ui';
import { Pop, useMe } from './AppShell';
import { Icon, type IconName } from './icons';
import { useRef_ } from './Ref';
import { RecordPicker } from './RecordPicker';
import { RecordTabs } from './RecordTabs';
import { KV, Line, Section } from './Detail';
import type { Lead } from '@shared/types/lead';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';

export type LeadFull = Lead & { contact: Contact | null; organization: Organization | null };
const ORIGIN: Record<string, string> = { manual: 'Manually created', import: 'Import', api: 'API', web_form: 'Web form', integration: 'Integration' };

export function LeadForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const ref = useRef_(); const a = useAction();
  const [f, setF] = useState({ title: '', amount: '', currency: 'USD', expectedCloseDate: '', sourceChannelId: '', labelId: '' });
  const [contact, setContact] = useState<{ id: string; name: string } | null>(null); const [org, setOrg] = useState<{ id: string; name: string } | null>(null);
  return (
    <Modal title="New lead" onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
      <RecordPicker label="Contact" kind="contacts" value={contact} onChange={setContact} /><RecordPicker label="Organization" kind="organizations" value={org} onChange={setOrg} />
      <div className="row"><Field label="Value"><input type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field><Field label="Currency"><input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
        <Field label="Expected close"><input type="date" value={f.expectedCloseDate} onChange={(e) => setF({ ...f, expectedCloseDate: e.target.value })} /></Field></div>
      <div className="row"><Field label="Source channel"><select value={f.sourceChannelId} onChange={(e) => setF({ ...f, sourceChannelId: e.target.value })}><option value="">–</option>{ref.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Label"><select value={f.labelId} onChange={(e) => setF({ ...f, labelId: e.target.value })}><option value="">–</option>{ref.labels.filter((l) => l.entityTypes.includes('lead')).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field></div>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.title.trim()} onClick={() => a.run(async () => {
        await post('/leads', { title: f.title, contactId: contact?.id ?? null, organizationId: org?.id ?? null, value: f.amount ? { amount: Number(f.amount), currency: f.currency || 'USD' } : null, expectedCloseDate: f.expectedCloseDate || null, sourceChannelId: f.sourceChannelId || null, labelIds: f.labelId ? [f.labelId] : [] });
        onSaved();
      })}>Save</Button></div>
    </Modal>
  );
}

                                                                                                        
export function ConvertModal({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const { pipelines } = useRef_(); const a = useAction();
  const visible = pipelines.filter((p) => p.isVisible);
  const [pipelineId, setPipeline] = useState(visible[0]?.id ?? ''); const stages = pipelines.find((p) => p.id === pipelineId)?.stages ?? [];
  const [stageId, setStage] = useState(stages[0]?.id ?? '');
  useEffect(() => { setStage(stages[0]?.id ?? ''); }, [pipelineId]);                                                   
  return (
    <Modal title={`Convert “${lead.title}” to a deal`} onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Pipeline"><select value={pipelineId} onChange={(e) => setPipeline(e.target.value)}>{visible.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Stage"><select value={stageId} onChange={(e) => setStage(e.target.value)}>{stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!stageId} onClick={() => a.run(async () => { const r = await post<{ deal: { id: string } }>(`/leads/${lead.id}/convert`, { pipelineId, stageId }); window.location.href = `/deals/${r.deal.id}/`; })}>Convert</Button></div>
    </Modal>
  );
}


                                                                                                                            
export function LeadSections({ l }: { l: LeadFull }) {
  const ref = useRef_();
  return (
    <>
      <Section title="Summary">
        <Line icon="note">{l.labelIds.length ? l.labelIds.map((x) => { const lb = ref.labels.find((y) => y.id === x); return lb ? <Badge key={x} color={lb.color}>{lb.name}</Badge> : null; }) : <span className="muted">No labels</span>}</Line>
        <Line icon="dollar">{l.value ? money(l.value) : <span className="muted">No value</span>}</Line>
        <Line icon="flag">{l.expectedCloseDate ? <>{dateOnly(l.expectedCloseDate)} <span className="muted">· Expected close date</span></> : <span className="muted">No expected close date</span>}</Line>
      </Section>
      <Section title="Details">
        <KV k="Owner">{ref.users.find((u) => u.id === l.ownerId)?.name}</KV>
        <KV k="Source origin">{ORIGIN[l.sourceOrigin]}</KV>
        <KV k="Source channel">{ref.channels.find((c) => c.id === l.sourceChannelId)?.name ?? '–'}</KV>
        <KV k="Source channel ID">{l.sourceChannelRef ?? '–'}</KV>
        <KV k="Created">{dateOnly(l.createdAt)}</KV>
        {l.isArchived && <KV k="Archived">{dateOnly(l.archivedAt)}</KV>}
      </Section>
      <Section title="Contact">{l.contact ? <><Line icon="contact"><DetailLink kind="contacts" id={l.contact.id}>{l.contact.name}</DetailLink></Line>{l.contact.phones[0] && <Line icon="phone">{l.contact.phones[0].value}</Line>}{l.contact.emails[0] && <Line icon="mail">{l.contact.emails[0].value}</Line>}</> : <span className="muted">No contact</span>}</Section>
      <Section title="Organization">{l.organization ? <><Line icon="org"><DetailLink kind="organizations" id={l.organization.id}>{l.organization.name}</DetailLink></Line>{l.organization.website && <Line icon="link">{l.organization.website}</Line>}</> : <span className="muted">No organization</span>}</Section>
    </>
  );
}

                                                                                         
export function useLeadActions(l: LeadFull, reload: () => Promise<unknown> | void, afterDelete: () => void) {
  const { can, me } = useMe(); const a = useAction(); const [convert, setConvert] = useState(false);
  const canConvert = !l.isArchived && !l.convertedDealId && can('leads:write') && can('deals:write');
  const canDelete = can('leads:delete') || (can('leads:delete_own') && l.ownerId === me.user.id);
  const archive = () => a.run(async () => { await post(`/leads/${l.id}/${l.isArchived ? 'unarchive' : 'archive'}`); await reload(); });
  const remove = () => a.run(async () => { if (confirm('Delete this lead?')) { await del(`/leads/${l.id}`); afterDelete(); } });
  const modal = convert ? <ConvertModal lead={l} onClose={() => setConvert(false)} /> : null;
  return { a, canConvert, canDelete, canWrite: can('leads:write'), openConvert: () => setConvert(true), archive, remove, modal };
}

                                                                                                          
const DRow = ({ icon, children, cap, empty }: { icon: IconName; children?: ReactNode; cap?: string; empty?: string }) => (
  <div className="drow"><span className="ico"><Icon name={icon} size={18} /></span>{children ? <span>{children}{cap && <span className="cap"> · {cap}</span>}</span> : <span className="muted">{empty}</span>}</div>
);

                                                                                                            
function DrawerSections({ l }: { l: LeadFull }) {
  const ref = useRef_(); const ch = ref.channels.find((c) => c.id === l.sourceChannelId);
  const labels = l.labelIds.map((x) => ref.labels.find((y) => y.id === x)).filter(Boolean);
  return (
    <>
      <div className="dh">Summary</div>
      <DRow icon="tag" empty="Add labels">{labels.length ? labels.map((lb) => <Badge key={lb!.id} color={lb!.color}>{lb!.name}</Badge>) : null}</DRow>
      <DRow icon="dollar" empty="Add value">{l.value ? money(l.value) : null}</DRow>
      <DRow icon="flag" empty="Set expected close date">{l.expectedCloseDate ? <>{dateOnly(l.expectedCloseDate)}<div className="cap">Expected close date</div></> : null}</DRow>
      <div className="dh">Details</div>
      <DRow icon="contact">{ref.users.find((u) => u.id === l.ownerId)?.name ?? 'Unassigned'}</DRow>
      <DRow icon="chevronRight" cap="Source origin">{ORIGIN[l.sourceOrigin]}</DRow>
      <DRow icon="link" cap="Source channel" empty="Source channel">{ch?.name}</DRow>
      <DRow icon="info" cap="Source channel ID" empty="Source channel ID">{l.sourceChannelRef}</DRow>
      <div className="dh">Contact</div>
      {l.contact ? <>
        <DRow icon="contact"><DetailLink kind="contacts" id={l.contact.id}><b>{l.contact.name}</b></DetailLink></DRow>
        <DRow icon="phone" empty="Phone">{l.contact.phones[0]?.value}</DRow>
        <DRow icon="mail" empty="Email">{l.contact.emails[0]?.value}</DRow>
      </> : <DRow icon="contact" empty="No contact linked" />}
      <div className="dh">Organization</div>
      {l.organization ? <>
        <DRow icon="org"><DetailLink kind="organizations" id={l.organization.id}><b>{l.organization.name}</b></DetailLink></DRow>
        <DRow icon="flag" empty="Address">{l.organization.address?.formatted}</DRow>
        <DRow icon="link" empty="Website">{l.organization.website}</DRow>
        <DRow icon="link" empty="LinkedIn profile">{l.organization.linkedinUrl}</DRow>
      </> : <DRow icon="org" empty="No organization linked" />}
    </>
  );
}

function DrawerLeft({ l, refresh, onClose, onChanged }: { l: LeadFull; refresh: () => Promise<unknown>; onClose: () => void; onChanged: () => void }) {
  const act = useLeadActions(l, refresh, () => { onChanged(); onClose(); });
  return (
    <div className="l">
      <div style={{ padding: '14px 18px 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
        <h2 style={{ fontSize: 20, fontWeight: 600, flex: 1, margin: 0 }}>{l.title}</h2>
        <a className="tbtn" href={`/leads/${l.id}/`} title="Open full page" aria-label="Open full page"><Icon name="board" size={18} /></a>
      </div>
      <div className="scroll" style={{ padding: '0 18px 14px' }}><DrawerSections l={l} /><ErrorBox error={act.a.error} /></div>
      <footer>
        <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More"><Icon name="more" size={18} /></button>} align="left">{act.canDelete ? <button style={{ color: 'var(--bad)' }} onClick={act.remove}><Icon name="trash" size={16} /> Delete lead</button> : <span className="muted" style={{ padding: 8 }}>No actions</span>}</Pop>
        <div style={{ flex: 1 }} />
        {act.canWrite && <button className="btn icon" onClick={act.archive} aria-label={l.isArchived ? 'Unarchive' : 'Archive'} title={l.isArchived ? 'Unarchive' : 'Archive'}><Icon name="archive" size={18} /></button>}
        {l.convertedDealId ? <a className="btn primary" href={`/deals/${l.convertedDealId}/`}>View deal</a> : act.canConvert && <Button variant="primary" onClick={act.openConvert}>Convert to deal</Button>}
      </footer>
      {act.modal}
    </div>
  );
}

                                                                                                                  
export function LeadDrawer({ id, onClose, onChanged, onPrev, onNext }: { id: string; onClose: () => void; onChanged: () => void; onPrev?: () => void; onNext?: () => void }) {
  const { data: l, error, reload } = useFetch(() => get<LeadFull>(`/leads/${id}`), [id]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const refresh = async () => { await reload(); onChanged(); };
  return (
    <div className="drawer-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="drawer" role="dialog" aria-label="Lead">
        <div className="dnav"><button onClick={onClose} aria-label="Close"><Icon name="x" size={20} /></button><button onClick={onPrev} disabled={!onPrev} aria-label="Previous lead"><Icon name="chevronUp" size={18} /></button><button onClick={onNext} disabled={!onNext} aria-label="Next lead"><Icon name="chevronDown" size={18} /></button></div>
        {l ? <DrawerLeft l={l} refresh={refresh} onClose={onClose} onChanged={onChanged} /> : <div className="l"><div className="scroll">{error ? <ErrorBox error={error} /> : <div className="empty">Loading…</div>}</div></div>}
        <div className="r">{l && <RecordTabs key={l.id} kind="lead" id={l.id} leadId={l.id} contactId={l.contactId} organizationId={l.organizationId} onChanged={refresh} compact notesFirst quickSchedule />}</div>
      </div>
    </div>
  );
}
