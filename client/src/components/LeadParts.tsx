'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { get, post, patch, del } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { Badge, Button, DetailLink, ErrorBox, Field, Modal, dateOnly, money, useAction } from './ui';
import { Pop, useMe } from './AppShell';
import { Icon, type IconName } from './icons';
import { useRef_ } from './Ref';
import { RecordTabs } from './RecordTabs';
import { KV, Line, Section } from './Detail';
import type { Lead } from '@shared/types/lead';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';

export type LeadFull = Lead & { contact: Contact | null; organization: Organization | null };
const ORIGIN: Record<string, string> = { manual: 'Manually created', import: 'Import', api: 'API', web_form: 'Web form', integration: 'Integration' };

type Named = { id?: string; name: string };
type ContactPoint = Contact['phones'][number];
const points = (list?: ContactPoint[]): ContactPoint[] => (list?.length ? list.map((p) => ({ ...p })) : [{ value: '', label: 'work', primary: true }]);
/** Only filled-in entries are saved, with exactly one of them marked as the main one. */
const kept = (list: ContactPoint[]) => { const full = list.filter((p) => p.value.trim()); const main = Math.max(0, full.findIndex((p) => p.primary)); return full.map((p, i) => ({ value: p.value.trim(), label: p.label, primary: i === main })); };
const CURRENCIES = ['PKR', 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'INR', 'CAD', 'AUD'];
const currencyName = (code: string) => { try { return `${code} · ${new Intl.DisplayNames(undefined, { type: 'currency' }).of(code)}`; } catch { return code; } };

/** Checks the same rules as the server's CreateLeadInput, so mistakes show before saving. Returns a message, or null when valid. */
function leadFormProblem(f: { title: string; amount: string; currency: string; sourceChannelRef: string }): string | null {
  if (!f.title.trim()) return 'Enter a title.';
  if (f.title.trim().length > 200) return 'The title can be at most 200 characters.';
  if (f.amount !== '') {
    const n = Number(f.amount);
    if (!Number.isFinite(n)) return 'The value must be a number.';
    if (n < 0) return 'The value cannot be negative.';
    if (n > 1e15) return 'The value is too large.';
    if (!/^[A-Za-z]{3}$/.test(f.currency)) return 'The currency must be a 3-letter code, such as USD.';
  }
  if (f.sourceChannelRef.length > 500) return 'The source channel ID can be at most 500 characters.';
  return null;
}

/** New-lead and edit-lead form. With `lead`, it edits that lead and sends only the fields that changed. A person or organization that does not exist yet is created from the typed name. */
export function LeadForm({ lead, onClose, onSaved }: { lead?: LeadFull; onClose: () => void; onSaved: () => void }) {
  const ref = useRef_(); const { me, can } = useMe(); const a = useAction();
  const [f, setF] = useState({
    title: lead?.title ?? '', amount: lead?.value ? String(lead.value.amount) : '', currency: lead?.value?.currency ?? 'PKR',
    expectedCloseDate: lead?.expectedCloseDate ?? '', sourceChannelId: lead?.sourceChannelId ?? '', sourceChannelRef: lead?.sourceChannelRef ?? '',
    labelIds: lead?.labelIds ?? [] as string[], ownerId: lead?.ownerId ?? me.user.id,
  });
  const [contact, setContact] = useState<Named>(lead?.contact ? { id: lead.contact.id, name: lead.contact.name } : { name: '' });
  const [org, setOrg] = useState<Named>(lead?.organization ? { id: lead.organization.id, name: lead.organization.name } : { name: '' });
  const [phones, setPhones] = useState<ContactPoint[]>(points(lead?.contact?.phones)); const [emails, setEmails] = useState<ContactPoint[]>(points(lead?.contact?.emails));
  // What the chosen person already has, so their record is written only when something here was changed.
  const [had, setHad] = useState(JSON.stringify([kept(points(lead?.contact?.phones)), kept(points(lead?.contact?.emails))]));
  // An existing person's details are not sent to a role that cannot read contacts, so they must not look empty and editable.
  const hidden = !!contact.id && !can('contacts:read');
  // The title follows the person or organization until someone types their own.
  const [titled, setTitled] = useState(!!lead);
  const leadLabels = ref.labels.filter((l) => l.entityTypes.includes('lead') || f.labelIds.includes(l.id));
  // The owner list comes from the users directory; keep the current owner selectable even if they are missing from it.
  const owners = ref.users.some((u) => u.id === f.ownerId) ? ref.users : [...ref.users, { id: f.ownerId, name: f.ownerId === me.user.id ? me.user.name : 'Current owner', email: '', avatarUrl: null }];
  const title = titled ? f.title : (contact.name || org.name).trim();
  const badEmail = emails.some((e) => e.value.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.value.trim()));
  const problem = leadFormProblem({ ...f, title }) ?? (badEmail ? 'Enter a valid email address.' : null);
  const toggleLabel = (id: string, on: boolean) => setF({ ...f, labelIds: on ? [...f.labelIds, id] : f.labelIds.filter((x) => x !== id) });
  const pickContact = (next: Named) => {
    setContact(next);
    if (next.id === contact.id) return;
    const blank = () => { setPhones(points()); setEmails(points()); setHad(JSON.stringify([[], []])); };
    if (!next.id) { if (contact.id) blank(); return; }
    void get<Contact & { organization?: { id: string; name: string } | null }>(`/contacts/${next.id}`).then((c) => {
      setPhones(points(c.phones)); setEmails(points(c.emails)); setHad(JSON.stringify([kept(points(c.phones)), kept(points(c.emails))]));
      if (c.organization) setOrg((o) => (o.name ? o : { id: c.organization!.id, name: c.organization!.name }));
    }).catch(blank);
  };

  const save = () => a.run(async () => {
    let organizationId = org.id ?? null;
    if (!organizationId && org.name.trim()) {
      organizationId = (await post<{ id: string }>('/organizations', { name: org.name.trim() })).id;
      setOrg({ id: organizationId, name: org.name.trim() }); // remembered, so a retry does not create it twice
    }
    let contactId = contact.id ?? null;
    const reach = { phones: kept(phones), emails: kept(emails) };
    if (!contactId && contact.name.trim()) {
      const [firstName, ...rest] = contact.name.trim().split(/\s+/);
      contactId = (await post<{ id: string }>('/contacts', { firstName, lastName: rest.join(' '), organizationId, ...reach })).id;
      setContact({ id: contactId, name: contact.name.trim() }); setHad(JSON.stringify([reach.phones, reach.emails]));
    } else if (contactId && can('contacts:update') && JSON.stringify([reach.phones, reach.emails]) !== had) {
      await patch(`/contacts/${contactId}`, reach); setHad(JSON.stringify([reach.phones, reach.emails]));
    }
    const body = {
      title: title.trim(), ownerId: f.ownerId, labelIds: f.labelIds,
      value: f.amount !== '' ? { amount: Number(f.amount), currency: f.currency.toUpperCase() } : null,
      expectedCloseDate: f.expectedCloseDate || null, contactId, organizationId,
      sourceChannelId: f.sourceChannelId || null, sourceChannelRef: f.sourceChannelRef.trim() || null,
    };
    if (!lead) { await post('/leads', body); onSaved(); return; }
    const before: Record<string, unknown> = {
      title: lead.title, ownerId: lead.ownerId, labelIds: lead.labelIds, value: lead.value, expectedCloseDate: lead.expectedCloseDate,
      contactId: lead.contactId, organizationId: lead.organizationId, sourceChannelId: lead.sourceChannelId, sourceChannelRef: lead.sourceChannelRef,
    };
    const changed = Object.fromEntries(Object.entries(body).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k])));
    if (Object.keys(changed).length) await patch(`/leads/${lead.id}`, changed);
    onSaved();
  });

  return (
    <Modal title={lead ? 'Edit lead' : 'Add lead'} onClose={onClose} wide>
      <ErrorBox error={a.error} />
      <div className="leadform">
        <div>
          <NameField label="Contact person" icon="contact" kind="contacts" value={contact} onChange={pickContact} canCreate={can('contacts:create')} />
          <NameField label="Organization" icon="org" kind="organizations" value={org} onChange={setOrg} canCreate={can('organizations:create')} />
          <Field label="Title"><input aria-label="Title" value={title} maxLength={200} onChange={(e) => { setTitled(true); setF({ ...f, title: e.target.value }); }} /></Field>
          <div className="row"><Field label="Value"><input aria-label="Value" type="number" min={0} step="any" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
            <Field label="Currency"><select aria-label="Currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{[...new Set([f.currency, ...CURRENCIES])].map((c) => <option key={c} value={c}>{currencyName(c)}</option>)}</select></Field></div>
          <Field label="Labels">{leadLabels.length ? <div className="chips">{leadLabels.map((l) => <label key={l.id} className="chip"><input type="checkbox" checked={f.labelIds.includes(l.id)} onChange={(e) => toggleLabel(l.id, e.target.checked)} /> {l.name}</label>)}</div> : <span className="muted">No lead labels yet. Add them in Settings.</span>}</Field>
          <Field label="Owner"><select aria-label="Owner" value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}>{owners.map((u) => <option key={u.id} value={u.id}>{u.name}{u.id === me.user.id ? ' (You)' : ''}</option>)}</select></Field>
          <Field label="Expected close date"><input aria-label="Expected close date" type="date" value={f.expectedCloseDate} onChange={(e) => setF({ ...f, expectedCloseDate: e.target.value })} /></Field>
          <Field label="Source channel"><select aria-label="Source channel" value={f.sourceChannelId} onChange={(e) => setF({ ...f, sourceChannelId: e.target.value })}><option value="">–</option>{ref.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Source channel ID"><input aria-label="Source channel ID" value={f.sourceChannelRef} maxLength={500} onChange={(e) => setF({ ...f, sourceChannelRef: e.target.value })} /></Field>
        </div>
        <div className="person">
          <div className="grouphead">Person</div>
          {hidden ? <p className="muted">Your role cannot see this person&apos;s phone and email.</p> : <>
            <PointFields label="Phone" type="tel" values={phones} onChange={setPhones} disabled={!contact.name.trim()} />
            <PointFields label="Email" type="email" values={emails} onChange={setEmails} disabled={!contact.name.trim()} /></>}
          {!contact.name.trim() && <p className="muted">Enter a contact person to add their phone and email.</p>}
        </div>
      </div>
      {problem && title !== '' && <div className="muted" role="status" style={{ marginBottom: 8 }}>{problem}</div>}
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!!problem} onClick={() => void save()}>Save</Button></div>
    </Modal>
  );
}

/** A name box that suggests existing records; a name that matches none of them becomes a new one on save. */
function NameField({ label, icon, kind, value, onChange, canCreate }: { label: string; icon: IconName; kind: 'contacts' | 'organizations'; value: Named; onChange: (v: Named) => void; canCreate: boolean }) {
  const [options, setOptions] = useState<{ id: string; name: string }[]>([]); const [open, setOpen] = useState(false);
  useEffect(() => {
    const q = value.name.trim();
    if (value.id || q.length < 2) { setOptions([]); return; }
    const t = setTimeout(() => get<{ items: { id: string; name: string }[] }>(`/${kind}`, { q, limit: 8 }).then((r) => setOptions(r.items)).catch(() => setOptions([])), 250);
    return () => clearTimeout(t);
  }, [value.id, value.name, kind]);
  return (
    <Field label={label}>
      <div className="namebox">
        <Icon name={icon} size={15} />
        <input aria-label={label} value={value.name} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 200)} onChange={(e) => { onChange({ name: e.target.value }); setOpen(true); }} />
        {!value.id && value.name.trim() && <span className="chip">{canCreate ? 'New' : 'Not found'}</span>}
        {open && options.length > 0 && <div className="lp-menu">{options.map((o) => <button type="button" key={o.id} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(o); setOpen(false); }}>{o.name}</button>)}</div>}
      </div>
    </Field>
  );
}

function PointFields({ label, type, values, onChange, disabled }: { label: string; type: string; values: ContactPoint[]; onChange: (v: ContactPoint[]) => void; disabled: boolean }) {
  const set = (i: number, patch: Partial<ContactPoint>) => onChange(values.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  return (
    <div className="field">
      <label>{label}</label>
      {values.map((v, i) => <div key={i} className="pointrow">
        <input type={type} aria-label={`${label} ${i + 1}`} value={v.value} disabled={disabled} onChange={(e) => set(i, { value: e.target.value })} />
        <select aria-label={`${label} ${i + 1} type`} value={v.label} disabled={disabled} onChange={(e) => set(i, { label: e.target.value as ContactPoint['label'] })}>{(['work', 'home', 'mobile', 'other'] as const).map((l) => <option key={l} value={l}>{l[0]!.toUpperCase() + l.slice(1)}</option>)}</select>
      </div>)}
      <button type="button" className="linkish" disabled={disabled || values.length >= 10} onClick={() => onChange([...values, { value: '', label: 'work', primary: false }])}>+ Add {label.toLowerCase()}</button>
    </div>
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

                                                                                                                            
/** "Add …" text that opens the edit form when the user may edit, plain grey text otherwise. */
const AddLink = ({ onEdit, children }: { onEdit?: () => void; children: ReactNode }) => (onEdit
  ? <button type="button" className="linkish" onClick={onEdit}>{children}</button>
  : <span className="muted">{children}</span>);

export function LeadSections({ l, onEdit }: { l: LeadFull; onEdit?: () => void }) {
  const ref = useRef_();
  const labels = l.labelIds.map((x) => ref.labels.find((y) => y.id === x)).filter(Boolean);
  return (
    <>
      <Section title="Summary" tools={onEdit && <button className="tbtn" style={{ padding: 2 }} onClick={onEdit} aria-label="Edit lead" title="Edit lead"><Icon name="pencil" size={16} /></button>}>
        <Line icon="note">{labels.length ? labels.map((lb) => <Badge key={lb!.id} color={lb!.color}>{lb!.name}</Badge>) : <AddLink onEdit={onEdit}>{onEdit ? 'Add labels' : 'No labels'}</AddLink>}</Line>
        <Line icon="dollar">{l.value ? money(l.value) : <AddLink onEdit={onEdit}>{onEdit ? 'Add value' : 'No value'}</AddLink>}</Line>
        <Line icon="flag">{l.expectedCloseDate ? <>{dateOnly(l.expectedCloseDate)} <span className="muted">· Expected close date</span></> : <AddLink onEdit={onEdit}>{onEdit ? 'Set expected close date' : 'No expected close date'}</AddLink>}</Line>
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
  const { can, me } = useMe(); const a = useAction(); const [convert, setConvert] = useState(false); const [edit, setEdit] = useState(false);
  const canConvert = !l.isArchived && !l.convertedDealId && can('leads:update') && can('deals:create');
  // The server refuses edits to a lead that has become a deal, so the edit controls are hidden for those.
  const canEdit = can('leads:update') && !l.convertedDealId;
  const canDelete = can('leads:delete') || (can('leads:delete_own') && l.ownerId === me.user.id);
  const archive = () => a.run(async () => { await post(`/leads/${l.id}/${l.isArchived ? 'unarchive' : 'archive'}`); await reload(); });
  const remove = () => a.run(async () => { if (confirm('Delete this lead?')) { await del(`/leads/${l.id}`); afterDelete(); } });
  const modal = <>
    {convert && <ConvertModal lead={l} onClose={() => setConvert(false)} />}
    {edit && <LeadForm lead={l} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
  </>;
  return { a, canConvert, canDelete, canEdit, canWrite: can('leads:update') && !(l.isArchived && l.convertedDealId), openConvert: () => setConvert(true), openEdit: canEdit ? () => setEdit(true) : undefined, archive, remove, modal };
}

                                                                                                          
const DRow = ({ icon, children, cap, empty, onEdit }: { icon: IconName; children?: ReactNode; cap?: string; empty?: string; onEdit?: () => void }) => (
  <div className="drow"><span className="ico"><Icon name={icon} size={18} /></span>{children ? <span>{children}{cap && <span className="cap"> · {cap}</span>}</span> : onEdit ? <button type="button" className="linkish" onClick={onEdit}>{empty}</button> : <span className="muted">{empty}</span>}</div>
);

                                                                                                            
function DrawerSections({ l, onEdit }: { l: LeadFull; onEdit?: () => void }) {
  const { can } = useMe(); const ref = useRef_(); const ch = ref.channels.find((c) => c.id === l.sourceChannelId);
  const labels = l.labelIds.map((x) => ref.labels.find((y) => y.id === x)).filter(Boolean);
  return (
    <>
      <div className="dh">Summary</div>
      <DRow icon="tag" empty={onEdit ? 'Add labels' : 'No labels'} onEdit={onEdit}>{labels.length ? labels.map((lb) => <Badge key={lb!.id} color={lb!.color}>{lb!.name}</Badge>) : null}</DRow>
      <DRow icon="dollar" empty={onEdit ? 'Add value' : 'No value'} onEdit={onEdit}>{l.value ? money(l.value) : null}</DRow>
      <DRow icon="flag" empty={onEdit ? 'Set expected close date' : 'No expected close date'} onEdit={onEdit}>{l.expectedCloseDate ? <>{dateOnly(l.expectedCloseDate)}<div className="cap">Expected close date</div></> : null}</DRow>
      <div className="dh">Details</div>
      <DRow icon="contact">{ref.users.find((u) => u.id === l.ownerId)?.name ?? 'Unassigned'}</DRow>
      <DRow icon="chevronRight" cap="Source origin">{ORIGIN[l.sourceOrigin]}</DRow>
      <DRow icon="link" cap="Source channel" empty={onEdit ? 'Add source channel' : 'No source channel'} onEdit={onEdit}>{ch?.name}</DRow>
      <DRow icon="info" cap="Source channel ID" empty={onEdit ? 'Add source channel ID' : 'No source channel ID'} onEdit={onEdit}>{l.sourceChannelRef}</DRow>
      <div className="dh">Contact</div>
      {l.contact ? <>
        <DRow icon="contact"><DetailLink kind="contacts" id={l.contact.id}><b>{l.contact.name}</b></DetailLink></DRow>
        {can('contacts:read') && <><DRow icon="phone" empty="Phone">{l.contact.phones[0]?.value}</DRow>
        <DRow icon="mail" empty="Email">{l.contact.emails[0]?.value}</DRow></>}
      </> : <DRow icon="contact" empty={onEdit ? 'Link a contact' : 'No contact linked'} onEdit={onEdit} />}
      <div className="dh">Organization</div>
      {l.organization ? <>
        <DRow icon="org"><DetailLink kind="organizations" id={l.organization.id}><b>{l.organization.name}</b></DetailLink></DRow>
        {can('organizations:read') && <><DRow icon="flag" empty="Address">{l.organization.address?.formatted}</DRow>
        <DRow icon="link" empty="Website">{l.organization.website}</DRow>
        <DRow icon="link" empty="LinkedIn profile">{l.organization.linkedinUrl}</DRow></>}
      </> : <DRow icon="org" empty={onEdit ? 'Link an organization' : 'No organization linked'} onEdit={onEdit} />}
    </>
  );
}

function DrawerLeft({ l, refresh, onClose, onChanged }: { l: LeadFull; refresh: () => Promise<unknown>; onClose: () => void; onChanged: () => void }) {
  const act = useLeadActions(l, refresh, () => { onChanged(); onClose(); });
  return (
    <div className="l">
      <div style={{ padding: '14px 18px 4px', display: 'flex', alignItems: 'center', gap: 8 }}>
        <h2 style={{ fontSize: 20, fontWeight: 600, flex: 1, margin: 0 }}>{l.title}</h2>
        {act.openEdit && <button className="tbtn" onClick={act.openEdit} title="Edit lead" aria-label="Edit lead"><Icon name="pencil" size={18} /></button>}
        <a className="tbtn" href={`/leads/${l.id}/`} title="Open full page" aria-label="Open full page"><Icon name="board" size={18} /></a>
      </div>
      <div className="scroll" style={{ padding: '0 18px 14px' }}><DrawerSections l={l} onEdit={act.openEdit} /><ErrorBox error={act.a.error} /></div>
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
