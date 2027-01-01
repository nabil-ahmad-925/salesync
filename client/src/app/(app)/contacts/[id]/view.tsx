'use client';
import { go } from '@/lib/nav';
import { ask, notify } from '@/lib/feedback';
import { useState } from 'react';
import { get, del, post, patch } from '@/lib/api/client';
import { useFetch, useRouteId } from '@/lib/hooks';
import { Badge, Button, DetailLink, ErrorBox, Loading, Saving, dateTime, money, useAction } from '@/components/ui';
import { ContactsNav, Pop, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Followers, Layout, KV, Line, Section, Some } from '@/components/Detail';
import { getAll } from '@/components/deals/names';
import { useRef_ } from '@/components/Ref';
import { RecordTabs, type LinkedRecord } from '@/components/RecordTabs';
import { DealsSection, Overview, OwnerPick, ProjectsSection, Stamps, type LinkedDeal } from '@/components/contacts/record';
import { DealForm } from '../../deals/page';
import { ContactForm } from '../../contacts/page';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';
import type { Lead } from '@shared/types/lead';
import type { Activity } from '@shared/types/activity';

type ContactFull = Contact & { organization: Organization | null };

export default function ContactView() {
  const id = useRouteId();
  const { can, me } = useMe(); const ref = useRef_(); const a = useAction();
  const { data: p, error, reload } = useFetch(() => (id ? get<ContactFull>(`/contacts/${id}`) : Promise.resolve(undefined)), [id]);
  const [linkType, setLinkType] = useState<'all' | 'direct' | 'participant'>('all');
  const deals = useFetch(() => (id && can('deals:read') ? getAll<LinkedDeal>('/deals', { contactId: id, linkType }) : Promise.resolve({ items: [] as LinkedDeal[] })), [id, linkType]);
  const leads = useFetch(() => (id && can('leads:read') ? getAll<Lead>('/leads', { contactId: id }) : Promise.resolve({ items: [] as Lead[] })), [id, can('leads:read')]);
  const acts = useFetch(() => (id && can('activities:read') ? getAll<Activity>('/activities', { contactId: id }) : Promise.resolve(undefined)), [id]);
  const [edit, setEdit] = useState(false); const [deal, setDeal] = useState(false); const [version, setVersion] = useState(0);
  useCrumbs('Contacts', 'People', p?.name ?? '…');
  if (error) return <ErrorBox error={error} />;
  if (!p) return <Loading />;
  const canWrite = can('contacts:update');
  const canDelete = can('contacts:delete') || (can('contacts:delete_own') && p.ownerId === me.user.id);
  const change = (body: Record<string, unknown>) => void a.run(async () => { await patch(`/contacts/${p.id}`, body); await reload(); });
  const logOutreach = (kind: 'sent' | 'reply') => a.run(async () => { await post('/outreach-events', { contactId: p.id, kind }); await reload(); setVersion((v) => v + 1); });
  const refresh = () => { void reload(); void deals.reload(); void acts.reload(); };
  const o = p.organization; const me_ = { id: p.id, name: p.name };
  const labels = p.labelIds.map((l) => ref.labels.find((y) => y.id === l)).filter(Boolean);
  const linked: LinkedRecord[] = [
    ...(leads.data?.items ?? []).map((l) => ({ kind: 'leads' as const, id: l.id, title: l.title, at: l.createdAt })),
    ...(deals.data?.items ?? []).map((d) => ({ kind: 'deals' as const, id: d.id, title: d.title, at: d.createdAt })),
  ];
  return (
    <SubLayout nav={<ContactsNav on="contacts" />}>
      <div className="detail-head">
        <span className="avatar lg" aria-hidden="true"><Icon name="contact" size={28} /></span><h1>{p.name}</h1><Saving on={a.busy} />
        <OwnerPick ownerId={p.ownerId} canEdit={canWrite} onChange={(ownerId) => change({ ownerId })} />
        <Followers ids={p.followerIds} canEdit={canWrite} onChange={(followerIds) => change({ followerIds })} />
        {can('deals:create') && <Button variant="primary" onClick={() => setDeal(true)}><Icon name="plus" size={16} /> Deal</Button>}
        <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More actions"><Icon name="more" size={18} /></button>}>
          {canWrite && <><button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit person</button>
            <button disabled={!!p.firstReachedAt} onClick={() => logOutreach('sent')}><Icon name="mail" size={16} /> {p.firstReachedAt ? 'Reached ✓' : 'Mark outreach sent'}</button>
            <button disabled={!!p.repliedAt} onClick={() => logOutreach('reply')}><Icon name="check" size={16} /> {p.repliedAt ? 'Replied ✓' : 'Mark replied'}</button></>}
          {canDelete && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (await ask(`Delete ${p.name}?`)) await a.run(async () => { await del(`/contacts/${p.id}`); notify(`${p.name} was deleted.`); go('/contacts/'); }); }}><Icon name="trash" size={16} /> Delete person</button>}
        </Pop>
      </div>
      <ErrorBox error={a.error} />
      <Layout
        left={<>
          <Section title="Summary">
            <Line icon="note">{labels.length ? <span>{labels.map((l) => <Badge key={l!.id} color={l!.color}>{l!.name}</Badge>)}</span>
              : canWrite ? <button className="linkish" onClick={() => setEdit(true)}>Add labels</button> : <span className="muted">No labels</span>}</Line>
            {p.emails.map((e) => <Line key={e.value} icon="mail"><a href={`mailto:${e.value}`}>{e.value}</a> <span className="muted">({e.label})</span></Line>)}
            {p.phones.map((e) => <Line key={e.value} icon="phone"><a href={`tel:${e.value}`}>{e.value}</a></Line>)}
            {o && <Line icon="org"><DetailLink kind="organizations" id={o.id}>{o.name}</DetailLink></Line>}
          </Section>
          <Section title="Details" tools={canWrite && <button className="btn ghost sm" onClick={() => setEdit(true)} aria-label="Edit details"><Icon name="pencil" size={15} /></button>}>
            <KV k="First name">{p.firstName}</KV><KV k="Last name">{p.lastName || '–'}</KV>
            <KV k="Status">{ref.statuses.find((s) => s.id === p.statusId)?.label ?? '–'}</KV>
            <KV k="LinkedIn profile">{p.linkedinUrl ? <a href={p.linkedinUrl} target="_blank" rel="noopener noreferrer">{p.linkedinUrl}</a> : '–'}</KV>
            <KV k="Source channel">{ref.channels.find((c) => c.id === p.sourceChannelId)?.name ?? '–'}</KV>
            <KV k="First reached">{dateTime(p.firstReachedAt)}</KV><KV k="Replied">{dateTime(p.repliedAt)}</KV>
          </Section>
          <Section title="Organization" tools={o && can('organizations:read') && <a href={`/organizations/${o.id}/`} aria-label="Open organization"><Icon name="chevronRight" size={16} /></a>}>
            {o ? <>
              <Line icon="org"><DetailLink kind="organizations" id={o.id}>{o.name}</DetailLink></Line>
              {can('organizations:read') && <><KV k="Labels">{o.labelIds.length ? o.labelIds.map((l) => { const x = ref.labels.find((y) => y.id === l); return x ? <Badge key={l} color={x.color}>{x.name}</Badge> : null; }) : '–'}</KV>
              <KV k="Address">{o.address?.formatted || '–'}</KV><KV k="Website">{o.website || '–'}</KV><KV k="LinkedIn profile">{o.linkedinUrl || '–'}</KV>
              <KV k="Industry">{ref.industries.find((i) => i.id === o.industryId)?.label ?? '–'}</KV><KV k="Annual revenue">{o.annualRevenue ? money(o.annualRevenue) : '–'}</KV><KV k="Number of employees">{o.numberOfEmployees ?? '–'}</KV></>}
            </> : canWrite ? <button className="linkish addline" onClick={() => setEdit(true)}><Icon name="plus" size={15} /> Link an organization</button> : <span className="muted">No organization linked</span>}
          </Section>
          {can('deals:read') && <DealsSection deals={deals.data?.items} error={deals.error} linkType={linkType} onLinkType={setLinkType} preset={{ contact: me_, ...(o ? { org: { id: o.id, name: o.name } } : {}) }} onChanged={refresh} />}
          <Overview activities={acts.data?.items ?? []} loading={acts.loading && !acts.data} createdAt={p.createdAt} lastActivityAt={p.lastActivityAt} />
          {can('leads:read') && <Section title="Leads" count={leads.data?.items.length}>
            <ErrorBox error={leads.error} />
            {leads.loading && !leads.data && <Loading small />}
            <Some rows={leads.data?.items ?? []}>{(lead) => <Line key={lead.id} icon="leads" action={<span className="muted">{lead.isArchived ? 'Archived' : 'Open'} · {money(lead.value)}</span>}>
              <DetailLink kind="leads" id={lead.id}>{lead.title}</DetailLink>
            </Line>}</Some>
            {can('leads:create') && <button className="linkish addline" disabled={a.busy} onClick={() => void a.run(async () => { await post<Lead>(`/contacts/${p.id}/convert-to-lead`, { title: p.name }); await leads.reload(); })}><Icon name="plus" size={15} /> Add new lead</button>}
          </Section>}
          <ProjectsSection deals={deals.data?.items ?? []} />
          <Stamps updatedAt={p.updatedAt} createdAt={p.createdAt} />
        </>}
        right={<RecordTabs key={version} kind="contact" id={p.id} contactId={p.id} organizationId={p.organizationId} onChanged={() => { void reload(); void acts.reload(); }} linked={linked} quickSchedule />}
      />
      {edit && <ContactForm contact={p} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
      {deal && <DealForm pipelineId={ref.pipelines[0]?.id ?? ''} initial={{ contact: me_, ...(o ? { org: { id: o.id, name: o.name } } : {}) }} onClose={() => setDeal(false)} onSaved={() => { setDeal(false); refresh(); }} />}
    </SubLayout>
  );
}
