'use client';
import { useState } from 'react';
import { get, del } from '@/lib/api/client';
import { useFetch, useRouteId } from '@/lib/hooks';
import { Avatar, Badge, Button, DetailLink, ErrorBox, Loading, money } from '@/components/ui';
import { ContactsNav, Pop, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Layout, KV, Line, Section } from '@/components/Detail';
import { useRef_ } from '@/components/Ref';
import { RecordTabs } from '@/components/RecordTabs';
import { OrgForm } from '../../contacts/page';
import type { Organization } from '@shared/types/organization';
import type { Contact } from '@shared/types/contact';

export default function OrgView() {
  const id = useRouteId(); useCrumbs('Contacts', 'Organizations');
  const { can, me } = useMe(); const ref = useRef_(); const [edit, setEdit] = useState(false);
  const { data: o, error, reload } = useFetch(() => (id ? get<Organization & { contacts: Contact[] }>(`/organizations/${id}`) : Promise.resolve(undefined)), [id]);
  if (error) return <ErrorBox error={error} />;
  if (!o) return <Loading />;
  const canDelete = can('organizations:delete') || (can('organizations:delete_own') && o.ownerId === me.user.id);
  const owner = ref.users.find((u) => u.id === o.ownerId);
  return (
    <SubLayout nav={<ContactsNav on="organizations" />}>
      <div className="detail-head">
        <span className="avatar lg" aria-hidden="true"><Icon name="org" size={28} /></span><h1>{o.name}</h1>
        <div className="owner"><Avatar name={owner?.name} /><div><div className="n">{owner?.name}</div><div className="r">Owner</div></div></div>
        {can('organizations:write') && <Button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit</Button>}
        {canDelete && <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More actions"><Icon name="more" size={18} /></button>}>
          <button style={{ color: 'var(--bad)' }} onClick={async () => { if (confirm(`Delete ${o.name}?`)) { await del(`/organizations/${o.id}`); window.location.href = '/contacts/'; } }}><Icon name="trash" size={16} /> Delete organization</button></Pop>}
      </div>
      <Layout
        left={<>
          <Section title="Summary">
            <Line icon="note">{o.labelIds.length ? o.labelIds.map((l) => { const x = ref.labels.find((y) => y.id === l); return x ? <Badge key={l} color={x.color}>{x.name}</Badge> : null; }) : <span className="muted">No labels</span>}</Line>
            {o.address && <Line icon="flag">{o.address.formatted}</Line>}
            {o.website && <Line icon="link">{o.website}</Line>}
          </Section>
          <Section title="Details">
            <KV k="Industry">{ref.industries.find((i) => i.id === o.industryId)?.label}</KV><KV k="Annual revenue">{money(o.annualRevenue)}</KV><KV k="Number of employees">{o.numberOfEmployees}</KV>
            <KV k="LinkedIn profile">{o.linkedinUrl}</KV><KV k="Deals">{o.openDealsCount} open, {o.closedDealsCount} closed</KV>
          </Section>
          <Section title="Contacts" count={o.contactsCount}>{o.contacts.length === 0 && <span className="muted">No contacts</span>}{o.contacts.map((p) => <Line key={p.id} icon="contact" action={<span className="muted">{p.emails[0]?.value}</span>}><DetailLink kind="contacts" id={p.id}>{p.name}</DetailLink></Line>)}</Section>
        </>}
        right={<RecordTabs kind="organization" id={o.id} organizationId={o.id} onChanged={reload} />}
      />
      {edit && <OrgForm org={o} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
    </SubLayout>
  );
}
