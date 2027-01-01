'use client';
import { useCallback, useEffect, useState } from 'react';
import { del, type Query } from '@/lib/api/client';
import { Button, Empty, ErrorBox, Loading, dateOnly, activityDate, money, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { Icon } from '@/components/icons';
import { ListTable, useColumns, type ColumnDef } from '@/components/ListToolbar';
import { getAll, useNames } from './names';
import type { Deal } from '@shared/types/deal';

const SORTERS: Record<string, (a: Row, b: Row) => number> = {
  title: (a, b) => a.title.localeCompare(b.title), value: (a, b) => a.value.amount - b.value.amount,
  organization: (a, b) => a.orgName.localeCompare(b.orgName), contact: (a, b) => a.personName.localeCompare(b.personName),
  expectedCloseDate: (a, b) => (a.expectedCloseDate ?? '9').localeCompare(b.expectedCloseDate ?? '9'),
  nextActivity: (a, b) => (a.nextActivityAt ?? '9').localeCompare(b.nextActivityAt ?? '9'), owner: (a, b) => a.ownerName.localeCompare(b.ownerName),
};
type Row = Deal & { orgName: string; personName: string; ownerName: string };

/** The Deals table: every deal matching the filters, across one pipeline or all of them. */
export function DealList({ pipelineId, query, showClosed, tick, onCount, onSchedule }: {
  pipelineId: string; query: Query; showClosed: boolean; tick: number; onCount: (n: number, more: boolean) => void; onSchedule: (d: Deal) => void;
}) {
  const { can, me } = useMe(); const { users, pipelines } = useRef_(); const a = useAction();
  const [deals, setDeals] = useState<Deal[]>(); const [error, setError] = useState<unknown>();
  const [sel, setSel] = useState<Set<string>>(new Set()); const [sort, setSort] = useState({ key: 'nextActivity', asc: true });
  const q = JSON.stringify(query);
  const load = useCallback(async () => {
    try {
      const r = await getAll<Deal>('/deals', { ...(JSON.parse(q) as Query), status: showClosed ? undefined : 'open' });
      const items = r.items.filter((d) => !pipelineId || d.pipelineId === pipelineId);
      setDeals(items); onCount(items.length, r.more); setError(undefined);
    } catch (e) { setError(e); setDeals([]); }
  }, [q, showClosed, pipelineId, onCount]);
  useEffect(() => { void load(); }, [load, tick]);

  const orgs = useNames('organizations', deals?.map((d) => d.organizationId) ?? []);
  const people = useNames('contacts', deals?.map((d) => d.contactId) ?? []);
  const rows: Row[] = (deals ?? []).map((d) => ({ ...d, orgName: (d.organizationId && orgs[d.organizationId]) || '', personName: (d.contactId && people[d.contactId]) || '', ownerName: users.find((u) => u.id === d.ownerId)?.name ?? (d.ownerId === me.user.id ? me.user.name : '') }));
  rows.sort((x, y) => (sort.asc ? 1 : -1) * SORTERS[sort.key]!(x, y));

  const pipeline = (d: Deal) => pipelines.find((p) => p.id === d.pipelineId);
  const defs: ColumnDef<Row>[] = [
    { key: 'title', label: 'Title', render: (d) => <a href={`/deals/${d.id}/`}>{d.title}</a> },
    { key: 'value', label: 'Value', num: true, render: (d) => money(d.value) },
    { key: 'organization', label: 'Organization', render: (d) => d.organizationId && <a href={`/organizations/${d.organizationId}/`}>{d.orgName}</a> },
    { key: 'contact', label: 'Contact person', render: (d) => d.contactId && <a href={`/contacts/${d.contactId}/`}>{d.personName}</a> },
    { key: 'expectedCloseDate', label: 'Expected close date', render: (d) => dateOnly(d.expectedCloseDate) },
    { key: 'nextActivity', label: 'Next activity date', render: (d) => d.nextActivityAt ? activityDate(d.nextActivityAt) : d.status === 'open' && can('activities:create') ? <button className="tbtn warn" style={{ padding: 0 }} onClick={() => onSchedule(d)}><Icon name="warning" size={15} /> No activity</button> : null },
    { key: 'owner', label: 'Owner', render: (d) => d.ownerName },
    { key: 'stage', label: 'Stage', defaultOff: true, render: (d) => pipeline(d)?.stages.find((s) => s.id === d.stageId)?.name },
    { key: 'pipeline', label: 'Pipeline', defaultOff: true, render: (d) => pipeline(d)?.name },
    { key: 'status', label: 'Status', defaultOff: true, render: (d) => d.status[0]!.toUpperCase() + d.status.slice(1) },
    { key: 'created', label: 'Deal created', defaultOff: true, render: (d) => dateOnly(d.createdAt) },
  ];
  const { cols, visible, save } = useColumns<Row>('deals.list', defs);
  const canDelete = (d: Deal) => can('deals:delete') || (can('deals:delete_own') && d.ownerId === me.user.id);
  const remove = (ids: string[]) => a.run(async () => {
    if (!confirm(ids.length === 1 ? 'Delete this deal?' : `Delete ${ids.length} deals?`)) return;
    try { for (const id of ids) await del(`/deals/${id}`); } finally { setSel(new Set()); await load(); }
  });
  const deletable = rows.filter((d) => sel.has(d.id) && canDelete(d)).map((d) => d.id);

  if (!deals) return <Loading />;
  return (
    <>
      {sel.size > 0 && <div className="bar bulk"><b>{sel.size} selected</b><div className="grow" />{deletable.length > 0 && <Button small variant="danger" busy={a.busy} onClick={() => remove(deletable)}>Delete {deletable.length}</Button>}</div>}
      <ErrorBox error={error ?? a.error} />
      {rows.length === 0 ? <Empty>No deals to show.</Empty> : <ListTable rows={rows} cols={cols} defs={defs} visible={visible} save={save} selected={sel} setSelected={setSel} gearLabel="Customize"
        sort={{ ...sort, keys: Object.keys(SORTERS), onSort: (key) => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true })) }}
        rowMenu={(d) => <>
          <button onClick={() => { window.location.href = `/deals/${d.id}/`; }}>Open</button>
          {can('activities:create') && <button onClick={() => onSchedule(d)}>Schedule activity</button>}
          {canDelete(d) && <button style={{ color: 'var(--bad)' }} onClick={() => remove([d.id])}>Delete</button>}
        </>} />}
    </>
  );
}
