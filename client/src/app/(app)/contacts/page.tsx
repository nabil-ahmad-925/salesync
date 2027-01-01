'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { useDebounced } from '@/lib/hooks';
import { Badge, Button, DetailLink, ErrorBox, Empty, Field, Modal, activityDate, dateTime, useAction } from '@/components/ui';
import { SubItem, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { Count, FilterMenu, ListTable, useColumns, type AdHoc, type ColumnDef } from '@/components/ListToolbar';
import { Icon } from '@/components/icons';
import { Pop } from '@/components/AppShell';
import { ContactsTimeline } from '@/components/ContactsTimeline';
import { MergeDuplicates } from '@/components/contacts/Duplicates';
import { FilterBuilder } from '@/components/FilterBuilder';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';
import type { ImportJob } from '@shared/types/import';

type Tab = 'contacts' | 'organizations' | 'timeline' | 'merge';

export default function Contacts() {
  const { can } = useMe();
  const [tab, setTab] = useState<Tab>(can('contacts:read') ? 'contacts' : 'organizations'); const [autoNew, setAutoNew] = useState<Tab | null>(null);
  const [showImport, setShowImport] = useState(false);
  useEffect(() => { const n = new URLSearchParams(window.location.search).get('new'); if (n === 'org' && can('organizations:read')) { setTab('organizations'); setAutoNew('organizations'); } else if (n === 'contact' && can('contacts:read')) setAutoNew('contacts'); }, []);
  useEffect(() => { const t = new URLSearchParams(window.location.search).get('tab'); if ((t === 'organizations' && can('organizations:read')) || t === 'timeline' || t === 'merge') setTab(t); }, []);
  const go = (t: Tab) => { setTab(t); window.history.replaceState(null, '', t === 'contacts' ? '/contacts/' : `/contacts/?tab=${t}`); };
  useCrumbs('Contacts', { contacts: 'People', organizations: 'Organizations', timeline: 'Contacts timeline', merge: 'Merge duplicates' }[tab]);
  const onImport = can('contacts:create') ? () => setShowImport(true) : undefined;
  const [adding, setAdding] = useState<'person' | 'organization' | null>(null); const [tick, setTick] = useState(0);
  return (
    <SubLayout nav={<>
      {can('contacts:read') && <SubItem icon="contact" on={tab === 'contacts'} onClick={() => go('contacts')}>People</SubItem>}
      {can('organizations:read') && <SubItem icon="org" on={tab === 'organizations'} onClick={() => go('organizations')}>Organizations</SubItem>}
      <SubItem icon="timeline" on={tab === 'timeline'} onClick={() => go('timeline')}>Contacts timeline</SubItem>
      <SubItem icon="merge" on={tab === 'merge'} onClick={() => go('merge')}>Merge duplicates</SubItem>
    </>}>
      {tab === 'contacts' && <ContactList autoNew={autoNew === 'contacts'} onImport={onImport} />}
      {tab === 'organizations' && <Orgs autoNew={autoNew === 'organizations'} onImport={onImport} />}
      {tab === 'timeline' && <ContactsTimeline key={tick} onAdd={setAdding} />}
      {adding === 'person' && <ContactForm onClose={() => setAdding(null)} onSaved={() => { setAdding(null); setTick((n) => n + 1); }} />}
      {adding === 'organization' && <OrgForm onClose={() => setAdding(null)} onSaved={() => { setAdding(null); setTick((n) => n + 1); }} />}
      {tab === 'merge' && <MergeDuplicates />}
      {showImport && <ImportModal onClose={() => setShowImport(false)} />}
    </SubLayout>
  );
}

                                                                                        
function usePaged<T>(path: string, params: Record<string, string | undefined>, deps: unknown[]) {
  const [items, setItems] = useState<T[]>([]); const [cursor, setCursor] = useState<string>(); const [loading, setLoading] = useState(true); const [error, setError] = useState<unknown>();
  const seq = useRef(0);
  const load = useCallback(async (more: boolean, after?: string) => {
    const mine = ++seq.current; setLoading(true);
    try { const r = await get<Page<T>>(path, { ...params, cursor: more ? after : undefined, limit: 50 }); if (mine !== seq.current) return; setItems((p) => (more ? [...p, ...r.items] : r.items)); setCursor(r.nextCursor); setError(undefined); }
    catch (e) { if (mine === seq.current) setError(e); } finally { if (mine === seq.current) setLoading(false); }
                                                           
  }, deps);
  useEffect(() => { void load(false); }, [load]);
  return { items, cursor, loading, error, more: () => load(true, cursor), reload: () => load(false) };
}

const CONTACT_FIELDS = [{ key: 'name', label: 'Name', type: 'text' as const }, { key: 'totalActivities', label: 'Total activities', type: 'number' as const }, { key: 'undoneActivities', label: 'Undone activities', type: 'number' as const },
  { key: 'openDealsCount', label: 'Open deals', type: 'number' as const }, { key: 'closedDealsCount', label: 'Closed deals', type: 'number' as const }, { key: 'linkedinUrl', label: 'LinkedIn', type: 'text' as const }];

function ContactList({ autoNew, onImport }: { autoNew?: boolean; onImport?: () => void }) {
  const { can, me } = useMe(); const ref = useRef_();
  const [q, setQ] = useState(''); const dq = useDebounced(q);
  const [ownerId, setOwner] = useState(''); const [labelId, setLabel] = useState(''); const [statusId, setStatus] = useState(''); const [saved, setSaved] = useState(''); const [adhoc, setAdhoc] = useState<AdHoc | null>(null);
  const [form, setForm] = useState(!!autoNew);
  const list = usePaged<Contact>('/contacts', { q: dq.length >= 2 ? dq : undefined, ownerId, labelId, statusId, savedFilterId: saved, filter: adhoc ? JSON.stringify(adhoc) : undefined }, [dq, ownerId, labelId, statusId, saved, adhoc]);
  const [orgNames, setOrgNames] = useState<Record<string, string>>({});
  useEffect(() => {
    const ids = [...new Set(list.items.map((p) => p.organizationId).filter((id): id is string => !!id && !orgNames[id]))];
    if (!ids.length || !can('organizations:read')) return;
    void Promise.all(ids.map(async (id) => {
      try { const org = await get<Organization>(`/organizations/${id}`); return [id, org.name] as const; }
      catch { return null; }
    })).then((results) => setOrgNames((current) => ({ ...current, ...Object.fromEntries(results.filter((r): r is readonly [string, string] => r !== null)) })));
  }, [list.items, orgNames]);
  const defs: ColumnDef<Contact>[] = [
    { key: 'name', label: 'Name', render: (p) => <a className="plain" href={`/contacts/${p.id}/`}>{p.name}</a> },
    { key: 'org', label: 'Organization', render: (p) => p.organizationId && <DetailLink kind="organizations" id={p.organizationId}>{orgNames[p.organizationId] ?? ''}</DetailLink> },
    { key: 'email', label: 'Email', render: (p) => { const e = p.emails.find((x) => x.primary) ?? p.emails[0]; return e ? <span className="mailchip"><a href={`mailto:${e.value}`}>{e.value}</a> ({e.label[0]!.toUpperCase() + e.label.slice(1)})</span> : ''; } },
    { key: 'phone', label: 'Phone', render: (p) => { const e = p.phones.find((x) => x.primary) ?? p.phones[0]; return e ? <a href={`tel:${e.value}`}>{e.value}</a> : ''; } },
    { key: 'closed', label: 'Closed deals', num: true, render: (p) => p.closedDealsCount },
    { key: 'open', label: 'Open deals', num: true, render: (p) => p.openDealsCount },
    { key: 'next', label: 'Next activity date', render: (p) => (p.nextActivityAt ? activityDate(p.nextActivityAt) : '') },
    { key: 'owner', label: 'Owner', render: (p) => ref.users.find((u) => u.id === p.ownerId)?.name ?? '' },
    { key: 'status', label: 'Status', render: (p) => ref.statuses.find((s) => s.id === p.statusId)?.label ?? '' },
    { key: 'labels', label: 'Labels', render: (p) => p.labelIds.map((id) => { const l = ref.labels.find((x) => x.id === id); return l ? <Badge key={id} color={l.color}>{l.name}</Badge> : null; }), defaultOff: true },
    { key: 'acts', label: 'Activities', num: true, render: (p) => p.totalActivities, defaultOff: true },
    { key: 'created', label: 'Created', render: (p) => dateTime(p.createdAt), defaultOff: true },
  ];
  const { cols, visible, save } = useColumns('contacts.list', defs);
  const [sel, setSel] = useState<Set<string>>(new Set());
  return (
    <>
      <div className="bar">
        {can('contacts:create') && <AddSplit label="Person" onAdd={() => setForm(true)} onImport={onImport} />}
        <div className="grow" />
        <Count n={list.items.length} more={!!list.cursor} one="person" many="people" onRefresh={() => void list.reload()} />
        <FilterMenu entityType="contact" fields={CONTACT_FIELDS} savedId={saved} setSavedId={setSaved} adhoc={adhoc} setAdhoc={setAdhoc} quickActive={!!(q || ownerId || statusId || labelId)} onClearQuick={() => { setQ(''); setOwner(''); setStatus(''); setLabel(''); }}>
          <input placeholder="Name contains (2+ letters)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search contacts" />
          <select value={ownerId} onChange={(e) => setOwner(e.target.value)} aria-label="Owner"><option value="">Any owner</option>{ref.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <select value={statusId} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">Any status</option>{ref.statuses.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
          <select value={labelId} onChange={(e) => setLabel(e.target.value)} aria-label="Label"><option value="">Any label</option>{ref.labels.filter((l) => l.entityTypes.includes('contact')).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
        </FilterMenu>
        <MoreMenu onImport={onImport} />
      </div>
      <Conditions fields={CONTACT_FIELDS} value={adhoc} onChange={(f) => { setAdhoc(f); setSaved(''); }} />
      <Bulk ids={[...sel].filter((id) => list.items.some((p) => p.id === id && (can('contacts:delete') || (can('contacts:delete_own') && p.ownerId === me.user.id))))} noun="person" path="/contacts" onDone={() => { setSel(new Set()); void list.reload(); }} />
      <ErrorBox error={list.error} />
      <ListTable rows={list.items} cols={cols} defs={defs} visible={visible} save={save} selected={sel} setSelected={setSel}
        rowMenu={(p) => <><a href={`/contacts/${p.id}/`}><Icon name="contact" size={16} /> Open</a>{(can('contacts:delete') || (can('contacts:delete_own') && p.ownerId === me.user.id)) && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (confirm(`Delete ${p.name}?`)) { await del(`/contacts/${p.id}`); void list.reload(); } }}><Icon name="trash" size={16} /> Delete</button>}</>} />
      {!list.loading && list.items.length === 0 && <Empty>No people match.</Empty>}
      {list.cursor && <div className="actions"><Button onClick={list.more} busy={list.loading}>Load more</Button></div>}
      {form && <ContactForm onClose={() => setForm(false)} onSaved={() => { setForm(false); void list.reload(); }} />}
    </>
  );
}

export function ContactForm({ onClose, onSaved, contact, organization }: { onClose: () => void; onSaved: (p: Contact) => void; contact?: Contact; organization?: { id: string; name: string } }) {
  const ref = useRef_(); const a = useAction();
  type Point = { value: string; label: 'work' | 'home' | 'mobile' | 'other'; primary: boolean };
  const [f, setF] = useState({ name: contact?.name ?? '', organizationId: contact?.organizationId ?? organization?.id ?? '', statusId: contact?.statusId ?? '', sourceChannelId: contact?.sourceChannelId ?? '', linkedinUrl: contact?.linkedinUrl ?? '', ownerId: contact?.ownerId ?? '' });
  const [emails, setEmails] = useState<Point[]>(contact?.emails.length ? contact.emails : [{ value: '', label: 'work', primary: true }]);
  const [phones, setPhones] = useState<Point[]>(contact?.phones.length ? contact.phones : [{ value: '', label: 'work', primary: true }]);
  const [labelIds, setLabelIds] = useState<string[]>(contact?.labelIds ?? []);
  const [orgs, setOrgs] = useState<Organization[]>([]); const [orgQ, setOrgQ] = useState(organization?.name ?? '');
  useEffect(() => { const t = setTimeout(() => { if (orgQ.length >= 2) get<Page<Organization>>('/organizations', { q: orgQ, limit: 8 }).then((r) => setOrgs(r.items)).catch(() => undefined); }, 250); return () => clearTimeout(t); }, [orgQ]);
  const submit = () => a.run(async () => {
    const names = f.name.trim().split(/\s+/);
    const normalizePoints = (points: Point[]) => {
      const valid = points.filter((p) => p.value.trim());
      return valid.some((p) => p.primary) ? valid : valid.map((p, i) => ({ ...p, primary: i === 0 }));
    };
    const body = { firstName: names[0] ?? '', lastName: names.slice(1).join(' '), emails: normalizePoints(emails), phones: normalizePoints(phones), labelIds,
      organizationId: f.organizationId || null, statusId: f.statusId || null, sourceChannelId: f.sourceChannelId || null, linkedinUrl: f.linkedinUrl || null, ...(f.ownerId ? { ownerId: f.ownerId } : {}) };
    const saved = contact ? await patch<Contact>(`/contacts/${contact.id}`, body) : await post<Contact>('/contacts', body);
    onSaved(saved);
  });
  return (
    <Modal title={contact ? 'Edit person' : 'New person'} onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
      <Field label="Organization (type to search)"><input value={orgQ} onChange={(e) => setOrgQ(e.target.value)} placeholder={f.organizationId ? 'Linked. Type to change' : 'Search organizations'} />
        {orgs.length > 0 && <select size={Math.min(orgs.length + 1, 5)} onChange={(e) => { setF({ ...f, organizationId: e.target.value }); setOrgQ(orgs.find((o) => o.id === e.target.value)?.name ?? ''); setOrgs([]); }}>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}</Field>
      {([['Phone', phones, setPhones], ['Email', emails, setEmails]] as const).map(([label, points, update]) => <Field key={label} label={label}>
        {points.map((point, index) => <div className="row" key={`${label}-${index}`} style={{ marginBottom: 6 }}>
          <input type={label === 'Email' ? 'email' : 'tel'} aria-label={`${label} ${index + 1}`} value={point.value} onChange={(e) => update(points.map((p, i) => i === index ? { ...p, value: e.target.value } : p))} />
          <select aria-label={`${label} type ${index + 1}`} value={point.label} onChange={(e) => update(points.map((p, i) => i === index ? { ...p, label: e.target.value as Point['label'] } : p))}>
            <option value="work">Work</option><option value="home">Home</option><option value="mobile">Mobile</option><option value="other">Other</option>
          </select>
          {index > 0 && <Button onClick={() => update(points.filter((_, i) => i !== index))}>Remove</Button>}
        </div>)}
        <button type="button" className="plain" onClick={() => update([...points, { value: '', label: 'work', primary: false }])}>+ Add {label.toLowerCase()}</button>
      </Field>)}
      <Field label="Labels"><select multiple value={labelIds} onChange={(e) => setLabelIds(Array.from(e.target.selectedOptions, (o) => o.value))}>
        {ref.labels.filter((l) => l.entityTypes.includes('contact')).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select></Field>
      <div className="row"><Field label="Owner"><select value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}><option value="">Me</option>{ref.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Status"><select value={f.statusId} onChange={(e) => setF({ ...f, statusId: e.target.value })}><option value="">–</option>{ref.statuses.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field></div>
      <div className="row"><Field label="Source channel"><select value={f.sourceChannelId} onChange={(e) => setF({ ...f, sourceChannelId: e.target.value })}><option value="">–</option>{ref.channels.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="LinkedIn URL"><input value={f.linkedinUrl} onChange={(e) => setF({ ...f, linkedinUrl: e.target.value })} placeholder="https://linkedin.com/in/…" /></Field></div>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.name.trim()} onClick={submit}>Save</Button></div>
    </Modal>
  );
}

const ORG_FIELDS = [{ key: 'name', label: 'Name', type: 'text' as const }, { key: 'contactsCount', label: 'Contacts', type: 'number' as const }, { key: 'totalActivities', label: 'Total activities', type: 'number' as const }, { key: 'closedDealsCount', label: 'Closed deals', type: 'number' as const }, { key: 'numberOfEmployees', label: 'Employees', type: 'number' as const }];
function Orgs({ autoNew, onImport }: { autoNew?: boolean; onImport?: () => void }) {
  const { can, me } = useMe(); const ref = useRef_();
  const canDelete = (o: Organization) => can('organizations:delete') || (can('organizations:delete_own') && o.ownerId === me.user.id);
  const [q, setQ] = useState(''); const dq = useDebounced(q); const [ownerId, setOwner] = useState(''); const [industryId, setIndustry] = useState(''); const [saved, setSaved] = useState(''); const [adhoc, setAdhoc] = useState<AdHoc | null>(null);
  const [form, setForm] = useState(!!autoNew);
  const list = usePaged<Organization>('/organizations', { q: dq.length >= 2 ? dq : undefined, ownerId, industryId, savedFilterId: saved, filter: adhoc ? JSON.stringify(adhoc) : undefined }, [dq, ownerId, industryId, saved, adhoc]);
  const defs: ColumnDef<Organization>[] = [
    { key: 'name', label: 'Name', render: (o) => <a className="plain" href={`/organizations/${o.id}/`}>{o.name}</a> },
    { key: 'address', label: 'Address', render: (o) => o.address?.formatted ?? '' }, { key: 'contacts', label: 'People', num: true, render: (o) => o.contactsCount },
    { key: 'closed', label: 'Closed deals', num: true, render: (o) => o.closedDealsCount },
    { key: 'open', label: 'Open deals', num: true, render: (o) => o.openDealsCount },
    { key: 'next', label: 'Next activity date', render: (o) => (o.nextActivityAt ? activityDate(o.nextActivityAt) : '') },
    { key: 'labels', label: 'Labels', defaultOff: true, render: (o) => o.labelIds.map((id) => { const l = ref.labels.find((x) => x.id === id); return l ? <Badge key={id} color={l.color}>{l.name}</Badge> : null; }) },
    { key: 'industry', label: 'Industry', defaultOff: true, render: (o) => ref.industries.find((i) => i.id === o.industryId)?.label ?? '' },
    { key: 'owner', label: 'Owner', render: (o) => ref.users.find((u) => u.id === o.ownerId)?.name ?? '' },
    { key: 'acts', label: 'Activities', num: true, render: (o) => o.totalActivities, defaultOff: true },
  ];
  const { cols, visible, save } = useColumns('organizations.list', defs);
  const [sel, setSel] = useState<Set<string>>(new Set());
  return (
    <>
      <div className="bar">
        {can('organizations:create') && <AddSplit label="Organization" onAdd={() => setForm(true)} onImport={onImport} />}
        <div className="grow" />
        <Count n={list.items.length} more={!!list.cursor} one="organization" many="organizations" onRefresh={() => void list.reload()} />
        <FilterMenu entityType="organization" fields={ORG_FIELDS} savedId={saved} setSavedId={setSaved} adhoc={adhoc} setAdhoc={setAdhoc} quickActive={!!(q || ownerId || industryId)} onClearQuick={() => { setQ(''); setOwner(''); setIndustry(''); }}>
          <input placeholder="Name contains (2+ letters)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search organizations" />
          <select value={ownerId} onChange={(e) => setOwner(e.target.value)} aria-label="Owner"><option value="">Any owner</option>{ref.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <select value={industryId} onChange={(e) => setIndustry(e.target.value)} aria-label="Industry"><option value="">Any industry</option>{ref.industries.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select>
        </FilterMenu>
        <MoreMenu onImport={onImport} />
      </div>
      <Conditions fields={ORG_FIELDS} value={adhoc} onChange={(f) => { setAdhoc(f); setSaved(''); }} />
      <Bulk ids={[...sel].filter((id) => list.items.some((o) => o.id === id && canDelete(o)))} noun="organization" path="/organizations" onDone={() => { setSel(new Set()); void list.reload(); }} />
      <ErrorBox error={list.error} />
      <ListTable rows={list.items} cols={cols} defs={defs} visible={visible} save={save} selected={sel} setSelected={setSel}
        rowMenu={(o) => <><a href={`/organizations/${o.id}/`}><Icon name="org" size={16} /> Open</a>{canDelete(o) && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (confirm(`Delete ${o.name}?`)) { await del(`/organizations/${o.id}`); void list.reload(); } }}><Icon name="trash" size={16} /> Delete</button>}</>} />
      {!list.loading && list.items.length === 0 && <Empty>No organizations match.</Empty>}
      {list.cursor && <div className="actions"><Button onClick={list.more} busy={list.loading}>Load more</Button></div>}
      {form && <OrgForm onClose={() => setForm(false)} onSaved={() => { setForm(false); void list.reload(); }} />}
    </>
  );
}

export function OrgForm({ onClose, onSaved, org }: { onClose: () => void; onSaved: (o: Organization) => void; org?: Organization }) {
  const ref = useRef_(); const a = useAction();
  const [f, setF] = useState({ name: org?.name ?? '', website: org?.website ?? '', address: org?.address?.formatted ?? '', industryId: org?.industryId ?? '', employees: org?.numberOfEmployees?.toString() ?? '', revenue: org?.annualRevenue?.amount.toString() ?? '', linkedinUrl: org?.linkedinUrl ?? '' });
  const submit = () => a.run(async () => {
    const body = { name: f.name, website: f.website || null, address: f.address ? { formatted: f.address } : null, industryId: f.industryId || null, numberOfEmployees: f.employees ? Number(f.employees) : null, annualRevenue: f.revenue ? { amount: Number(f.revenue), currency: 'USD' } : null, linkedinUrl: f.linkedinUrl || null };
    onSaved(org ? await patch<Organization>(`/organizations/${org.id}`, body) : await post<Organization>('/organizations', body));
  });
  return (
    <Modal title={org ? 'Edit organization' : 'New organization'} onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
      <div className="row"><Field label="Website"><input value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></Field><Field label="LinkedIn"><input value={f.linkedinUrl} onChange={(e) => setF({ ...f, linkedinUrl: e.target.value })} /></Field></div>
      <Field label="Address"><input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      <div className="row"><Field label="Industry"><select value={f.industryId} onChange={(e) => setF({ ...f, industryId: e.target.value })}><option value="">–</option>{ref.industries.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></Field>
        <Field label="Employees"><input type="number" min={0} value={f.employees} onChange={(e) => setF({ ...f, employees: e.target.value })} /></Field><Field label="Annual revenue (USD)"><input type="number" min={0} value={f.revenue} onChange={(e) => setF({ ...f, revenue: e.target.value })} /></Field></div>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.name.trim()} onClick={submit}>Save</Button></div>
    </Modal>
  );
}

function ImportModal({ onClose }: { onClose: () => void }) {
  const ref = useRef_(); const a = useAction();
  const [channelId, setChannel] = useState(''); const [job, setJob] = useState<ImportJob>();
  useEffect(() => {
    if (!job || job.status === 'done' || job.status === 'failed') return;
    const t = setInterval(() => get<ImportJob>(`/imports/${job.id}`).then(setJob).catch(() => undefined), 2000);
    return () => clearInterval(t);
  }, [job]);
  const start = (file: File) => a.run(async () => {
    const { id, uploadUrl } = await post<{ id: string; uploadUrl: string }>('/imports', { fileName: file.name, defaultChannelId: channelId || null });
    const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'text/csv' }, body: file });
    if (!res.ok) throw new Error('Upload failed');
    setJob(await get<ImportJob>(`/imports/${id}`));
  });
  return (
    <Modal title="Import contacts from CSV" onClose={onClose}>
      <ErrorBox error={a.error} />
      <p className="muted">Columns recognised: first name, last name (or name), email, phone, organization, linkedin, status, channel. A contact whose email already exists is skipped.</p>
      <Field label="Default source channel"><select value={channelId} onChange={(e) => setChannel(e.target.value)}><option value="">None</option>{ref.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      {!job && <input type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void start(f); }} />}
      {job && <div className={job.status === 'failed' ? 'err' : 'okmsg'}>Import {job.status}. {job.total} rows read, {job.created} created, {job.skipped} skipped.{job.errors.slice(0, 5).map((e, i) => <div key={i}>Row {e.row}: {e.message}</div>)}</div>}
      <div className="actions"><Button onClick={onClose}>Close</Button></div>
    </Modal>
  );
}

                                                                        
function AddSplit({ label, onAdd, onImport }: { label: string; onAdd: () => void; onImport?: () => void }) {
  return <div className="split green"><Button variant="primary" onClick={onAdd}><Icon name="plus" size={16} /> {label}</Button>
    <Pop trigger={(t) => <Button variant="primary" aria-label="More add options" onClick={t}><Icon name="chevronDown" size={14} /></Button>}>
      <button onClick={onAdd}><Icon name="plus" size={16} /> Add {label.toLowerCase()}</button>{onImport && <button onClick={onImport}><Icon name="archive" size={16} /> Import from CSV</button>}
    </Pop></div>;
}
function MoreMenu({ onImport }: { onImport?: () => void }) {
  return <Pop trigger={(t) => <button className="btn icon" aria-label="More" onClick={t}><Icon name="more" size={16} /></button>}>
    {onImport && <button onClick={onImport}><Icon name="archive" size={16} /> Import from CSV</button>}
    <a href="/contacts/?tab=merge"><Icon name="merge" size={16} /> Merge duplicates</a>
  </Pop>;
}

/** The "Add condition" line under a list's toolbar. */
function Conditions({ fields, value, onChange }: { fields: typeof CONTACT_FIELDS | typeof ORG_FIELDS; value: AdHoc | null; onChange: (f: AdHoc | null) => void }) {
  const [open, setOpen] = useState(false);
  return <div className="condline">
    <button className="tbtn" onClick={() => setOpen(true)}><Icon name="filter" size={14} /> {value ? `Conditions (${value.conditions.length})` : 'Add condition'}</button>
    {value && <button className="linkish" onClick={() => onChange(null)}>Clear</button>}
    {open && <FilterBuilder fields={fields} initial={value ?? { match: 'all', conditions: [] }} onClose={() => setOpen(false)} onApply={(f) => onChange(f)} />}
  </div>;
}

/** What can be done with the ticked rows. */
function Bulk({ ids, noun, path, onDone }: { ids: string[]; noun: string; path: string; onDone: () => void }) {
  const a = useAction();
  if (!ids.length) return <ErrorBox error={a.error} />;
  return <div className="bar bulk"><b>{ids.length} selected</b><div className="grow" />
    <Button small variant="danger" busy={a.busy} onClick={() => a.run(async () => {
      if (!confirm(`Delete ${ids.length} ${noun}${ids.length === 1 ? ' record' : ' records'}?`)) return;
      try { for (const id of ids) await del(`${path}/${id}`); } finally { onDone(); }
    })}>Delete</Button></div>;
}
