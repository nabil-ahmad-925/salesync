'use client';
import { go } from '@/lib/nav';
import { get } from '@/lib/api/client';
import { useFetch, useRouteId } from '@/lib/hooks';
import { Button, ErrorBox, Loading } from '@/components/ui';
import { Pop, SubItem, SubLayout, useCrumbs } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Layout } from '@/components/Detail';
import { RecordTabs } from '@/components/RecordTabs';
import { LeadSections, useLeadActions, type LeadFull } from '@/components/LeadParts';

function Inner({ l, reload }: { l: LeadFull; reload: () => Promise<unknown> }) {
  const act = useLeadActions(l, reload, () => { go('/leads/'); });
  return (
    <SubLayout nav={<SubItem icon="inboxTray" on href="/leads/">Leads Inbox</SubItem>}>
      <div className="detail-head"><h1>{l.title}</h1>
        {l.convertedDealId && <a className="btn" href={`/deals/${l.convertedDealId}/`}>View deal</a>}
        {act.canConvert && <Button variant="primary" disabled={act.a.busy} onClick={act.openConvert}>Convert to deal</Button>}
        {act.openEdit && <Button onClick={act.openEdit}><Icon name="pencil" size={16} /> Edit</Button>}
        {act.canWrite && <Button busy={act.a.busy} onClick={act.archive}><Icon name="archive" size={16} /> {l.isArchived ? 'Unarchive' : 'Archive'}</Button>}
        {act.canDelete && <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More"><Icon name="more" size={18} /></button>}><button style={{ color: 'var(--bad)' }} onClick={act.remove}><Icon name="trash" size={16} /> Delete lead</button></Pop>}</div>
      <ErrorBox error={act.a.error} />
      <Layout left={<LeadSections l={l} onEdit={act.openEdit} />} right={<RecordTabs kind="lead" id={l.id} leadId={l.id} contactId={l.contactId} organizationId={l.organizationId} onChanged={reload} />} />
      {act.modal}
    </SubLayout>
  );
}

export default function LeadView() {
  const id = useRouteId(); 
  const { data: l, error, reload } = useFetch(() => (id ? get<LeadFull>(`/leads/${id}`) : Promise.resolve(undefined)), [id]);
  useCrumbs('Leads', l?.title ?? '…');
  if (error) return <ErrorBox error={error} />;
  if (!l) return <Loading />;
  return <Inner l={l} reload={reload} />;
}
