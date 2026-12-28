'use client';
import { useState } from 'react';
import { get, del, post, patch } from '@/lib/api/client';
import { useFetch, useRouteId } from '@/lib/hooks';
import { Avatar, Badge, Button, DetailLink, ErrorBox, Loading, dateOnly, dateTime, money, useAction } from '@/components/ui';
import { ContactsNav, Pop, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Followers, Layout, KV, Line, Section } from '@/components/Detail';
import { useRef_ } from '@/components/Ref';
import { RecordTabs } from '@/components/RecordTabs';
import { ContactForm } from '../../contacts/page';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';
import type { Deal } from '@shared/types/deal';
import type { Lead } from '@shared/types/lead';
import type { Page } from '@/lib/api/client';

type ContactFull = Contact & { organization: Organization | null };
type LinkedDeal = Deal & {
  linkedBy: 'direct' | 'participant';
  organization: { id: string; name: string } | null;
  contactPerson: { id: string; name: string } | null;
  owner: { id: string; name: string } | null;
};

export default function ContactView() {
  const id = useRouteId(); useCrumbs('Contacts', 'Contacts');
  const { can, me } = useMe(); const ref = useRef_(); const a = useAction();
  const { data: p, error, reload } = useFetch(() => (id ? get<ContactFull>(`/contacts/${id}`) : Promise.resolve(undefined)), [id]);
  const [dealLinkType, setDealLinkType] = useState<'all' | 'direct' | 'participant'>('all');
  const deals = useFetch(() => (id ? get<Page<LinkedDeal>>('/deals', { contactId: id, linkType: dealLinkType, limit: '100' }) : Promise.resolve(undefined)), [id, dealLinkType]);
  const leads = useFetch(() => (id && can('leads:read') ? get<Page<Lead>>('/leads', { contactId: id, limit: '100' }) : Promise.resolve({ items: [] as Lead[] })), [id, can('leads:read')]);
  const [edit, setEdit] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!p) return <Loading />;
  const canDelete = can('contacts:delete') || (can('contacts:delete_own') && p.ownerId === me.user.id);
  const logOutreach = (kind: 'sent' | 'reply') => a.run(async () => { await post('/outreach-events', { contactId: p.id, kind }); await reload(); });
  const owner = ref.users.find((u) => u.id === p.ownerId); const o = p.organization;
  const labels = p.labelIds.map((l) => ref.labels.find((y) => y.id === l)).filter(Boolean);
  return (
    <SubLayout nav={<ContactsNav on="contacts" />}>
      <div className="detail-head">
        <span className="avatar lg" aria-hidden="true"><Icon name="contact" size={28} /></span><h1>{p.name}</h1>
        <div className="owner"><Avatar name={owner?.name} /><div><div className="n">{owner?.name}</div><div className="r">Owner</div></div></div>
        <Followers ids={p.followerIds} canEdit={can('contacts:write')} onChange={(next) => void a.run(async () => { await patch(`/contacts/${p.id}`, { followerIds: next }); await reload(); })} />
        {can('deals:write') && <a className="btn primary" href="/deals/?new=1"><Icon name="plus" size={16} /> Deal</a>}
        <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More actions"><Icon name="more" size={18} /></button>}>
          {can('contacts:write') && <><button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit contact</button>
            <button disabled={!!p.firstReachedAt} onClick={() => logOutreach('sent')}><Icon name="mail" size={16} /> {p.firstReachedAt ? 'Reached ✓' : 'Mark outreach sent'}</button>
            <button disabled={!!p.repliedAt} onClick={() => logOutreach('reply')}><Icon name="check" size={16} /> {p.repliedAt ? 'Replied ✓' : 'Mark replied'}</button></>}
          {canDelete && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (confirm(`Delete ${p.name}?`)) { await del(`/contacts/${p.id}`); window.location.href = '/contacts/'; } }}><Icon name="trash" size={16} /> Delete contact</button>}
        </Pop>
      </div>
      <ErrorBox error={a.error} />
      <Layout
        left={<>
          <Section title="Summary" defaultOpen={false} tools={can('contacts:write') && <button className="btn ghost sm" onClick={() => setEdit(true)} aria-label="Edit"><Icon name="pencil" size={15} /></button>}>
            <Line icon="note">{labels.length ? labels.map((l) => <Badge key={l!.id} color={l!.color}>{l!.name}</Badge>) : <a href="#" onClick={(e) => { e.preventDefault(); setEdit(true); }}>Add labels</a>}</Line>
            {p.emails.map((e) => <Line key={e.value} icon="mail"><a href={`mailto:${e.value}`}>{e.value}</a> <span className="muted">({e.label})</span></Line>)}
            {p.phones.map((e) => <Line key={e.value} icon="phone"><a href={`tel:${e.value}`}>{e.value}</a></Line>)}
            {o && <Line icon="org"><DetailLink kind="organizations" id={o.id}>{o.name}</DetailLink></Line>}
           </Section>
          <Section title="Details" defaultOpen={false} tools={can('contacts:write') && <button className="btn ghost sm" onClick={() => setEdit(true)} aria-label="Edit details"><Icon name="pencil" size={15} /></button>}>
            <KV k="First name">{p.firstName}</KV><KV k="Last name">{p.lastName || '–'}</KV>
            <KV k="Status">{ref.statuses.find((s) => s.id === p.statusId)?.label}</KV>
            <KV k="LinkedIn profile">{p.linkedinUrl ? <a href={p.linkedinUrl} target="_blank" rel="noopener noreferrer">{p.linkedinUrl}</a> : '–'}</KV>
            <KV k="Source channel">{ref.channels.find((c) => c.id === p.sourceChannelId)?.name}</KV>
            <KV k="First reached">{dateTime(p.firstReachedAt)}</KV><KV k="Replied">{dateTime(p.repliedAt)}</KV>
            <KV k="Activities">{p.doneActivities} done, {p.undoneActivities} to do</KV>
          </Section>
          <Section title="Organization" tools={o && <a href={`/organizations/${o.id}/`} aria-label="Open organization"><Icon name="chevronRight" size={16} /></a>}>
            {o ? <>
              <Line icon="org"><DetailLink kind="organizations" id={o.id}>{o.name}</DetailLink></Line>
              <KV k="Labels">{o.labelIds.map((l) => { const x = ref.labels.find((y) => y.id === l); return x ? <Badge key={l} color={x.color}>{x.name}</Badge> : null; })}</KV>
              <KV k="Address">{o.address?.formatted}</KV><KV k="Website">{o.website}</KV><KV k="LinkedIn profile">{o.linkedinUrl}</KV>
              <KV k="Industry">{ref.industries.find((i) => i.id === o.industryId)?.label}</KV><KV k="Annual revenue">{money(o.annualRevenue)}</KV><KV k="Number of employees">{o.numberOfEmployees}</KV>
            </> : <span className="muted">No organization linked</span>}
          </Section>
          <Section title="Deals" count={deals.data?.items.length}>
            <ErrorBox error={deals.error} />
            <div className="filters" role="tablist" aria-label="Linked deal type">
              {([['all', 'All'], ['direct', 'Linked directly'], ['participant', 'Linked through participants']] as const).map(([value, label]) =>
                <button key={value} role="tab" aria-selected={dealLinkType === value} className={dealLinkType === value ? 'on' : ''} onClick={() => setDealLinkType(value)}>{label}</button>)}
            </div>
            {deals.data?.items.length === 0 && <span className="muted">No linked deals</span>}
            {!!deals.data?.items.length && <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr>
              <th>Title</th><th>Value</th><th>Organization</th><th>Contact person</th><th>Expected close date</th><th>Next activity date</th><th>Owner</th>
            </tr></thead><tbody>{deals.data.items.map((d) => <tr key={d.id}>
              <td><DetailLink kind="deals" id={d.id}>{d.title}</DetailLink></td><td>{money(d.value)}</td>
              <td>{d.organization && <DetailLink kind="organizations" id={d.organization.id}>{d.organization.name}</DetailLink>}</td>
              <td>{d.contactPerson && <DetailLink kind="contacts" id={d.contactPerson.id}>{d.contactPerson.name}</DetailLink>}</td>
              <td>{dateOnly(d.expectedCloseDate)}</td><td>{dateOnly(d.nextActivityAt)}</td><td>{d.owner?.name ?? '–'}</td>
            </tr>)}</tbody></table></div>}
          </Section>
          {can('leads:read') && <Section title="Leads" count={leads.data?.items.length} tools={can('leads:write') && <Button small busy={a.busy} onClick={() => void a.run(async () => {
            await post<Lead>(`/contacts/${p.id}/convert-to-lead`, { title: p.name });
            await leads.reload();
          })}>Add lead</Button>}>
            <ErrorBox error={leads.error} />
            {leads.data?.items.length === 0 && <span className="muted">No linked leads</span>}
            {leads.data?.items.map((lead) => <Line key={lead.id} icon="leads" action={<span className="muted">{lead.isArchived ? 'Converted' : 'Open'} · {money(lead.value)}</span>}>
              <DetailLink kind="leads" id={lead.id}>{lead.title}</DetailLink>
            </Line>)}
          </Section>}
        </>}
        right={<RecordTabs kind="contact" id={p.id} contactId={p.id} organizationId={p.organizationId} onChanged={reload} />}
      />
      {edit && <ContactForm contact={p} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
    </SubLayout>
  );
}
