'use client';
import { go } from '@/lib/nav';
import { ask, notify } from '@/lib/feedback';
import { useState } from 'react';
import { get, del, patch, type Page } from '@/lib/api/client';
import { useFetch, useRouteId } from '@/lib/hooks';
import { useMore } from '@/lib/paging';
import { Badge, Button, DetailLink, ErrorBox, Loading, Saving, money, useAction } from '@/components/ui';
import { ContactsNav, Pop, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Followers, Layout, KV, Line, Section, Some } from '@/components/Detail';
import { getAll } from '@/components/deals/names';
import { useRef_ } from '@/components/Ref';
import { RecordTabs, type LinkedRecord } from '@/components/RecordTabs';
import { DealsSection, Overview, OwnerPick, ProjectsSection, Stamps, type LinkedDeal } from '@/components/contacts/record';
import { DealForm } from '../../deals/page';
import { ContactForm, OrgForm } from '../../contacts/page';
import type { Organization } from '@shared/types/organization';
import type { Contact } from '@shared/types/contact';
import type { Lead } from '@shared/types/lead';
import type { Activity } from '@shared/types/activity';

export default function OrgView() {
  const id = useRouteId();
  const { can, me } = useMe(); const ref = useRef_(); const a = useAction();
  const [edit, setEdit] = useState(false); const [deal, setDeal] = useState(false); const [person, setPerson] = useState(false);
  const { data: o, error, reload } = useFetch(() => (id ? get<Organization & { contacts: Contact[] }>(`/organizations/${id}`) : Promise.resolve(undefined)), [id]);
  const deals = useFetch(() => (id && can('deals:read') ? getAll<LinkedDeal>('/deals', { organizationId: id }) : Promise.resolve({ items: [] as LinkedDeal[] })), [id]);
  const leads = useFetch(() => (id && can('leads:read') ? getAll<Lead>('/leads', { organizationId: id }) : Promise.resolve({ items: [] as Lead[] })), [id]);
  const acts = useFetch(() => (id && can('activities:read') ? getAll<Activity>('/activities', { organizationId: id }) : Promise.resolve(undefined)), [id]);
  // Without access to people, the organization itself carries just their names.
  const people = useMore<Contact>(async (cursor, limit) => (id && can('contacts:read') ? get<Page<Contact>>('/contacts', { organizationId: id, cursor, limit }) : { items: [] }), [id], 10);
  useCrumbs('Contacts', 'Organizations', o?.name ?? '…');
  if (error) return <ErrorBox error={error} />;
  if (!o) return <Loading />;
  const canWrite = can('organizations:update');
  const canDelete = can('organizations:delete') || (can('organizations:delete_own') && o.ownerId === me.user.id);
  const change = (body: Record<string, unknown>) => void a.run(async () => { await patch(`/organizations/${o.id}`, body); await reload(); });
  const refresh = () => { void reload(); void deals.reload(); void acts.reload(); };
  const self = { id: o.id, name: o.name }; const members = can('contacts:read') ? people.items : o.contacts;
  const linked: LinkedRecord[] = [
    ...(leads.data?.items ?? []).map((l) => ({ kind: 'leads' as const, id: l.id, title: l.title, at: l.createdAt })),
    ...(deals.data?.items ?? []).map((d) => ({ kind: 'deals' as const, id: d.id, title: d.title, at: d.createdAt })),
  ];
  const labels = o.labelIds.map((l) => ref.labels.find((y) => y.id === l)).filter(Boolean);
  return (
    <SubLayout nav={<ContactsNav on="organizations" />}>
      <div className="detail-head">
        <span className="avatar lg" aria-hidden="true"><Icon name="org" size={28} /></span><h1>{o.name}</h1><Saving on={a.busy} />
        <OwnerPick ownerId={o.ownerId} canEdit={canWrite} onChange={(ownerId) => change({ ownerId })} />
        <Followers ids={o.followerIds} canEdit={canWrite} onChange={(followerIds) => change({ followerIds })} />
        {can('deals:create') && <Button variant="primary" onClick={() => setDeal(true)}><Icon name="plus" size={16} /> Deal</Button>}
        {(canWrite || canDelete) && <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More actions"><Icon name="more" size={18} /></button>}>
          {canWrite && <button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit organization</button>}
          {canDelete && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (await ask(`Delete ${o.name}?`)) await a.run(async () => { await del(`/organizations/${o.id}`); notify(`${o.name} was deleted.`); go('/contacts/?tab=organizations'); }); }}><Icon name="trash" size={16} /> Delete organization</button>}
        </Pop>}
      </div>
      <ErrorBox error={a.error} />
      <Layout
        left={<>
          <Section title="Summary">
            <Line icon="note">{labels.length ? <span>{labels.map((l) => <Badge key={l!.id} color={l!.color}>{l!.name}</Badge>)}</span>
              : canWrite ? <button className="linkish" onClick={() => setEdit(true)}>Add labels</button> : <span className="muted">No labels</span>}</Line>
            <Line icon="flag">{o.address?.formatted || (canWrite ? <button className="linkish" onClick={() => setEdit(true)}>Add address</button> : <span className="muted">No address</span>)}</Line>
          </Section>
          <Section title="Details" tools={canWrite && <button className="btn ghost sm" onClick={() => setEdit(true)} aria-label="Edit details"><Icon name="pencil" size={15} /></button>}>
            <KV k="Website">{o.website || '–'}</KV><KV k="LinkedIn profile">{o.linkedinUrl || '–'}</KV>
            <KV k="Industry">{ref.industries.find((i) => i.id === o.industryId)?.label ?? '–'}</KV><KV k="Annual revenue">{o.annualRevenue ? money(o.annualRevenue) : '–'}</KV><KV k="Number of employees">{o.numberOfEmployees ?? '–'}</KV>
          </Section>
          {can('deals:read') && <DealsSection deals={deals.data?.items} error={deals.error} preset={{ org: self }} onChanged={refresh} />}
          <Section title="People" count={o.contactsCount} tools={can('contacts:create') && <button className="btn ghost sm" aria-label="Add person" onClick={() => setPerson(true)}><Icon name="plus" size={16} /></button>}>
            <ErrorBox error={people.error} />
            {!people.ready && !people.error ? <Loading small /> : members.length === 0 && !people.error && <span className="muted">No people linked yet</span>}
            {members.map((p) => <Line key={p.id} icon="contact" action={<span className="muted">{p.emails[0]?.value}</span>}><DetailLink kind="contacts" id={p.id}>{p.name}</DetailLink></Line>)}
            {people.more && <div className="loadmore"><Button small busy={people.loading} onClick={() => void people.loadMore()}>Load more</Button></div>}
          </Section>
          <Overview activities={acts.data?.items ?? []} loading={acts.loading && !acts.data} createdAt={o.createdAt} lastActivityAt={o.lastActivityAt} />
          <ProjectsSection deals={deals.data?.items ?? []} />
          <Stamps updatedAt={o.updatedAt} createdAt={o.createdAt} />
        </>}
        right={<RecordTabs kind="organization" id={o.id} organizationId={o.id} onChanged={() => { void reload(); void acts.reload(); }} linked={linked} quickSchedule />}
      />
      {edit && <OrgForm org={o} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
      {person && <ContactForm organization={self} onClose={() => setPerson(false)} onSaved={() => { setPerson(false); void reload(); void people.reload(); }} />}
      {deal && <DealForm pipelineId={ref.pipelines[0]?.id ?? ''} initial={{ org: self }} onClose={() => setDeal(false)} onSaved={() => { setDeal(false); refresh(); }} />}
    </SubLayout>
  );
}
