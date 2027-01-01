'use client';
import { ask } from '@/lib/feedback';
import { useEffect, useState, type ReactNode } from 'react';
import { del, get, post, type Page } from '@/lib/api/client';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import { ErrorBox, IconAction, Loading, RowActions, Saving, Updating } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { BOARD_NAME, ChooseFields, People, Tags, isLate, shortDay, stamp, useDealNames, useVisible, type AdHoc, type Choice, type Phase, type Project } from './kit';

const COLUMNS: Choice[] = [
  { key: 'title', label: 'Title', locked: true }, { key: 'labels', label: 'Labels' }, { key: 'progress', label: 'Progress' }, { key: 'board', label: 'Board' }, { key: 'phase', label: 'Phase' },
  { key: 'start', label: 'Start date' }, { key: 'end', label: 'End date' }, { key: 'deals', label: 'Deals' }, { key: 'client', label: 'Client' }, { key: 'owner', label: 'Members' },
  { key: 'id', label: 'ID', off: true }, { key: 'description', label: 'Description', off: true }, { key: 'updated', label: 'Update time', off: true }, { key: 'created', label: 'Project created', off: true }, { key: 'completed', label: 'Completed on', off: true },
];

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function ProjectList({ owner, state, adhoc, tick, phases, late, onCount, onOpen, onChanged, onError }: {
  owner?: string; state?: 'open' | 'completed'; adhoc: AdHoc | null; tick: number; phases: Phase[]; late: Record<string, number>; onCount: (n: number) => void; onOpen: (p: Project) => void; onChanged: () => Promise<void>; onError: (e: unknown) => void;
}) {
  const { can } = useMe(); const { users } = useRef_();
  const { visible, save, error } = useVisible('projects.list', COLUMNS);
  const [choose, setChoose] = useState(false); const [picked, setPicked] = useState<Project[]>([]);
  const [sort, setSort] = useState<{ key: string; asc: boolean }>({ key: 'created', asc: false });
  const cols = COLUMNS.filter((c) => c.locked || visible[c.key]);
  const filter = adhoc ? JSON.stringify(adhoc) : undefined;
  const list = usePages<Project>((cursor, limit) => get<Page<Project>>('/projects', { sort: sort.key, dir: sort.asc ? 'asc' : 'desc', memberId: owner, state, filter, tz: filter && zone(), cursor, limit }), [sort.key, sort.asc, owner, state, filter]);
  const rows = list.items; const deals = useDealNames(rows.flatMap((p) => p.linkedDealIds));
  useEffect(() => { if (tick) void list.reload(); }, [tick]);
  useEffect(() => { onCount(list.seen); }, [list.seen]);
  useEffect(() => { setPicked([]); }, [owner, state, filter]);
  // A project picked on another page stays picked. The newest copy is used where there is one, for its version.
  const picks = picked.map((p) => rows.find((x) => x.id === p.id) ?? p); const sel = picks.map((p) => p.id); const pageOn = rows.length > 0 && rows.every((p) => sel.includes(p.id));
  const [going, setGoing] = useState<string[]>([]); const busy = going.length > 0;
  const bulk = async (ids: string[], fn: (p: Project) => Promise<unknown>) => {
    setGoing(ids); let failed: unknown;
    try { for (const id of ids) await fn([...rows, ...picks].find((p) => p.id === id)!); setPicked([]); } catch (e) { failed = e; }
    await onChanged(); setGoing([]); if (failed) onError(failed);
  };
  const cell = (p: Project, k: string): ReactNode => {
    switch (k) {
      case 'title': return <button className="linkish plain" onClick={() => onOpen(p)}>{p.title}</button>;
      case 'labels': return <Tags tags={p.tags} />;
      case 'progress': {
        const { done, total } = p.progress; const over = p.progress.source === 'tasks' ? late[p.id] ?? 0 : 0;
        return <span className="pbar" title={`${done} of ${total} done${over ? `, ${over} overdue` : ''}`}><span className="track"><i style={{ width: total ? `${(done / total) * 100}%` : 0 }} /><i className="over" style={{ width: total ? `${(over / total) * 100}%` : 0 }} /></span>{done}/{total}</span>;
      }
      case 'start': return p.startDate ? shortDay(p.startDate) : '';
      case 'end': return p.endDate ? <span className={isLate(p) ? 'late' : ''}>{shortDay(p.endDate)}</span> : '';
      case 'deals': return p.linkedDealIds.map((d, i) => <span key={d}>{i ? ', ' : ''}<a href={`/deals/${d}/`}>{deals[d] || '…'}</a></span>);
      case 'owner': return <People ids={p.memberIds} users={users} />;
      case 'updated': return stamp(p.updatedAt);
      case 'created': return stamp(p.createdAt);
      case 'completed': return p.completedOn ? shortDay(p.completedOn) : '';
      case 'board': return BOARD_NAME;
      case 'phase': return phases.find((c) => c.id === p.columnId)?.name ?? '';
      case 'client': return p.clientName ?? '';
      case 'id': return p.id;
      case 'description': return p.summary;
      default: return '';
    }
  };
  return (<>
    <ErrorBox error={list.error} />
    {!!error && <div className="err">Your column choice could not be saved.</div>}
    {sel.length > 0 && <div className="bar bulk"><b>{sel.length} selected</b><Saving on={busy} /><div className="grow" />
      {can('projects:update') && <Drop align="right" width={200} trigger={(t) => <button className="btn sm" disabled={busy} onClick={t}>Move to phase <Icon name="chevronDown" size={13} /></button>}>
        {(close) => <>{phases.map((c) => <button key={c.id} onClick={() => { close(); void bulk(sel, (p) => post(`/projects/${p.id}/move`, { columnId: c.id, version: p.version })); }}>{c.name}</button>)}</>}
      </Drop>}
      {can('projects:update') && <button className="btn sm" disabled={busy} onClick={() => void bulk(sel, (p) => post(`/projects/${p.id}/archive`, { version: p.version }))}>Archive</button>}
      {can('projects:delete') && <button className="btn sm" disabled={busy} onClick={async () => { if (await ask(`Delete ${sel.length === 1 ? 'this project and its' : `${sel.length} projects and their`} tasks?`)) void bulk(sel, (p) => del(`/projects/${p.id}`)); }}>Delete</button>}
      <button className="btn sm" onClick={() => setPicked([])}>Clear</button></div>}
    <Updating on={list.loading && rows.length > 0}><div className="tablewrap"><table className="table acts cards">
      <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all on this page" checked={pageOn} onChange={(e) => setPicked([...picks.filter((p) => !rows.some((r) => r.id === p.id)), ...(e.target.checked ? rows : [])])} /></th>
        {cols.map((c) => <th key={c.key}><button className="thsort" onClick={() => setSort({ key: c.key, asc: sort.key === c.key ? !sort.asc : true })}>{c.label}{sort.key === c.key && <Icon name={sort.asc ? 'arrowUp' : 'arrowDown'} size={13} />}</button></th>)}
        <th className="rowmenu"><button className="tbtn" style={{ padding: 2 }} aria-label="Customize columns" title="Customize columns" onClick={() => setChoose(true)}><Icon name="gear" size={17} /></button></th></tr></thead>
      <tbody>{rows.map((p) => <tr key={p.id} className={`${sel.includes(p.id) ? 'sel' : ''} ${going.includes(p.id) ? 'is-busy' : ''}`} aria-busy={going.includes(p.id)}>
        <td className="chk"><input type="checkbox" aria-label={`Select ${p.title}`} checked={sel.includes(p.id)} onChange={(e) => setPicked(e.target.checked ? [...picks, p] : picks.filter((x) => x.id !== p.id))} /></td>
        {cols.map((c) => <td key={c.key} data-label={c.label}><div className="cell-in">{cell(p, c.key)}</div></td>)}
        <td className="rowmenu"><RowActions><IconAction icon={can('projects:update') ? 'pencil' : 'eye'} label={`${can('projects:update') ? 'Edit' : 'View'} ${p.title}`} onClick={() => onOpen(p)} />
          {can('projects:update') && <IconAction icon="archive" label={`Archive ${p.title}`} disabled={busy} onClick={() => void bulk([p.id], () => post(`/projects/${p.id}/archive`, { version: p.version }))} />}
          {can('projects:delete') && <IconAction danger icon="trash" label={`Delete ${p.title}`} disabled={busy} onClick={async () => { if (await ask(`Delete "${p.title}" and its tasks?`)) void bulk([p.id], () => del(`/projects/${p.id}`)); }} />}</RowActions></td>
      </tr>)}</tbody>
    </table></div></Updating>
    <Pager {...list.pager} />
    {rows.length === 0 && list.loading && <Loading />}
    {rows.length === 0 && !list.loading && !list.error && <div className="empty">No projects to show.</div>}
    {choose && <ChooseFields title="Customize columns" choices={COLUMNS} visible={visible} onSave={save} onClose={() => setChoose(false)} />}
  </>);
}
