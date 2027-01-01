'use client';
import { ask, notify } from '@/lib/feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, del, type Page, type Query } from '@/lib/api/client';
import { IconAction, Button, Empty, ErrorBox, NameOr, dateOnly, activityDate, money, useAction } from '@/components/ui';
import { EditDealModal, type DealFull } from '@/components/deals/EditDeal';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { Icon } from '@/components/icons';
import { ListTable, useColumns, type ColumnDef } from '@/components/ListToolbar';
import { useNames } from './names';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import type { Deal } from '@shared/types/deal';

const SORTERS: Record<string, (a: Row, b: Row) => number> = {
  title: (a, b) => a.title.localeCompare(b.title), value: (a, b) => a.value.amount - b.value.amount,
  organization: (a, b) => a.orgName.localeCompare(b.orgName), contact: (a, b) => a.personName.localeCompare(b.personName),
  expectedCloseDate: (a, b) => (a.expectedCloseDate ?? '9').localeCompare(b.expectedCloseDate ?? '9'),
  nextActivity: (a, b) => (a.nextActivityAt ?? '9').localeCompare(b.nextActivityAt ?? '9'), owner: (a, b) => a.ownerName.localeCompare(b.ownerName),
};
type Row = Deal & { orgName: string; personName: string; ownerName: string };

export type DealStatus = 'open' | 'won' | 'lost' | 'all';
export function DealList({ pipelineId, query, status, tick, onCount, onSchedule }: {
  pipelineId: string; query: Query; status: DealStatus; tick: number; onCount: (n: number, more: boolean) => void; onSchedule: (d: Deal) => void;
}) {
  const { can, me } = useMe(); const { users, pipelines } = useRef_(); const a = useAction();
  const [sel, setSel] = useState<Set<string>>(new Set()); const [sort, setSort] = useState({ key: 'nextActivity', asc: true });
  const q = JSON.stringify(query); const [going, setGoing] = useState<string | null>(null);
  const list = usePages<Deal>((cursor, limit) => {
    // The server filters by pipeline only through the conditions, so the chosen pipeline joins them. "Match any" cannot take it, and is narrowed here.
    const base = JSON.parse(q) as Query; let extra: { match: string; conditions: unknown[] } = base.filter ? JSON.parse(String(base.filter)) : { match: 'all', conditions: [] }; const joins = extra.match === 'all';
    if (pipelineId && joins) extra = { match: 'all', conditions: [...extra.conditions, { field: 'pipelineId', operator: 'eq', value: pipelineId }] };
    return get<Page<Deal>>('/deals', { ...base, filter: extra.conditions.length ? JSON.stringify(extra) : undefined, status: status === 'all' ? undefined : status, cursor, limit })
      .then((r) => (pipelineId && !joins ? { ...r, items: r.items.filter((d) => d.pipelineId === pipelineId) } : r));
  }, [q, status, pipelineId]);
  const { items: deals, loading, error, reload: load } = list;
  useEffect(() => { if (tick) void list.reload(); }, [tick]);
  useEffect(() => { onCount(loading && !deals.length ? -1 : list.seen, list.more); }, [loading, deals.length, list.seen, list.more, onCount]);
  useEffect(() => setSel(new Set()), [q, status, pipelineId, list.pager.page]);

  const orgs = useNames('organizations', deals.map((d) => d.organizationId));
  const people = useNames('contacts', deals.map((d) => d.contactId));
  const rows: Row[] = deals.map((d) => ({ ...d, orgName: (d.organizationId && orgs[d.organizationId]) || '', personName: (d.contactId && people[d.contactId]) || '', ownerName: users.find((u) => u.id === d.ownerId)?.name ?? (d.ownerId === me.user.id ? me.user.name : '') }));
  rows.sort((x, y) => (sort.asc ? 1 : -1) * SORTERS[sort.key]!(x, y));

  const pipeline = (d: Deal) => pipelines.find((p) => p.id === d.pipelineId);
  const defs: ColumnDef<Row>[] = [
    { key: 'title', label: 'Title', render: (d) => <a href={`/deals/${d.id}/`}>{d.title}</a> },
    { key: 'value', label: 'Value', num: true, render: (d) => money(d.value) },
    { key: 'organization', label: 'Organization', render: (d) => d.organizationId && <a href={`/organizations/${d.organizationId}/`}><NameOr name={orgs[d.organizationId]} /></a> },
    { key: 'contact', label: 'Contact person', render: (d) => d.contactId && <a href={`/contacts/${d.contactId}/`}><NameOr name={people[d.contactId]} /></a> },
    { key: 'expectedCloseDate', label: 'Expected close date', render: (d) => dateOnly(d.expectedCloseDate) },
    { key: 'nextActivity', label: 'Next activity date', render: (d) => d.nextActivityAt ? activityDate(d.nextActivityAt) : d.status === 'open' && can('activities:create') ? <button className="tbtn warn" style={{ padding: 0 }} onClick={() => onSchedule(d)}><Icon name="warning" size={15} /> No activity</button> : null },
    { key: 'owner', label: 'Owner', render: (d) => d.ownerName },
    { key: 'stage', label: 'Stage', defaultOff: true, render: (d) => pipeline(d)?.stages.find((s) => s.id === d.stageId)?.name },
    { key: 'pipeline', label: 'Pipeline', defaultOff: true, render: (d) => pipeline(d)?.name },
    { key: 'status', label: 'Status', defaultOff: true, render: (d) => d.status[0]!.toUpperCase() + d.status.slice(1) },
    { key: 'created', label: 'Deal created', defaultOff: true, render: (d) => dateOnly(d.createdAt) },
  ];
  const { cols, visible, save } = useColumns<Row>('deals.list', defs);
  const closing: ColumnDef<Row>[] = status === 'won' ? [{ key: 'wonAt', label: 'Won on', render: (d) => dateOnly(d.wonAt) }] : status === 'lost' ? [{ key: 'lostAt', label: 'Lost on', render: (d) => dateOnly(d.lostAt) }, { key: 'lostReason', label: 'Lost reason', render: (d) => d.lostReason || '–' }] : [];
  const canDelete = (d: Deal) => can('deals:delete') || (can('deals:delete_own') && d.ownerId === me.user.id);
  const remove = async (ids: string[]) => {
    if (!await ask(ids.length === 1 ? 'Delete this deal?' : `Delete ${ids.length} deals?`)) return;
    setGoing(ids.length === 1 ? ids[0]! : null);
    await a.run(async () => { try { for (const id of ids) await del(`/deals/${id}`); notify(ids.length === 1 ? 'The deal was deleted.' : `${ids.length} deals were deleted.`); } finally { setSel(new Set()); await load(); } });
    setGoing(null);
  };
  const [editing, setEditing] = useState<DealFull | null>(null);
  const edit = async (id: string) => { setGoing(id); await a.run(async () => setEditing(await get<DealFull>(`/deals/${id}`))); setGoing(null); };
  const deletable = rows.filter((d) => sel.has(d.id) && canDelete(d)).map((d) => d.id);

  return (
    <>
      {sel.size > 0 && <div className="bar bulk"><b>{sel.size} selected</b><div className="grow" />{deletable.length > 0 && <Button small variant="danger" busy={a.busy} onClick={() => remove(deletable)}>Delete {deletable.length}</Button>}</div>}
      <ErrorBox error={error ?? a.error} />
      {rows.length === 0 && !loading ? <Empty>{status === 'won' ? 'No won deals yet. Open a deal and choose “Won” when it closes.' : status === 'lost' ? 'No lost deals.' : 'No deals to show.'}</Empty> : <ListTable loading={loading} busyId={going} rows={rows} cols={[...cols.filter((c) => c.key !== 'nextActivity' || (status !== 'won' && status !== 'lost')), ...closing]} defs={defs} visible={visible} save={save} selected={sel} setSelected={setSel} gearLabel="Customize"
        sort={{ ...sort, keys: Object.keys(SORTERS), onSort: (key) => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true })) }}
        actions={(d) => <>
          <IconAction icon="eye" label={`View ${d.title}`} href={`/deals/${d.id}/`} />
          {can('activities:create') && <IconAction icon="activities" label={`Schedule an activity for ${d.title}`} onClick={() => onSchedule(d)} />}
          {can('deals:update') && <IconAction icon="pencil" label={`Edit ${d.title}`} disabled={!!going} onClick={() => void edit(d.id)} />}
          {canDelete(d) && <IconAction danger icon="trash" label={`Delete ${d.title}`} disabled={!!going} onClick={() => void remove([d.id])} />}
        </>} />}
      <Pager {...list.pager} />
      {editing && <EditDealModal deal={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </>
  );
}
