'use client';
import { ask } from '@/lib/feedback';
import { useState, type ReactNode } from 'react';
import { del, post } from '@/lib/api/client';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { useSlices } from '@/lib/paging';
import { IconAction, RowActions, Saving } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { BOARD_NAME, ChooseFields, People, Tags, isLate, shortDay, stamp, useVisible, type Choice, type Phase, type Project } from './kit';

const COLUMNS: Choice[] = [
  { key: 'title', label: 'Title', locked: true }, { key: 'labels', label: 'Labels' }, { key: 'progress', label: 'Progress' }, { key: 'board', label: 'Board' }, { key: 'phase', label: 'Phase' },
  { key: 'start', label: 'Start date' }, { key: 'end', label: 'End date' }, { key: 'deals', label: 'Deals' }, { key: 'client', label: 'Client' }, { key: 'owner', label: 'Members' },
  { key: 'id', label: 'ID', off: true }, { key: 'description', label: 'Description', off: true }, { key: 'updated', label: 'Update time', off: true }, { key: 'created', label: 'Project created', off: true }, { key: 'completed', label: 'Completed on', off: true },
];

export function ProjectList({ projects, phases, deals, late, onOpen, onChanged, onError }: {
  projects: Project[]; phases: Phase[]; deals: Record<string, string>; late: Record<string, number>; onOpen: (p: Project) => void; onChanged: () => Promise<void>; onError: (e: unknown) => void;
}) {
  const { can } = useMe(); const { users } = useRef_();
  const { visible, save, error } = useVisible('projects.list', COLUMNS);
  const [choose, setChoose] = useState(false); const [picked, setPicked] = useState<string[]>([]);
  const [sort, setSort] = useState<{ key: string; asc: boolean }>({ key: 'created', asc: false });
  const cols = COLUMNS.filter((c) => c.locked || visible[c.key]);
  const phase = (p: Project) => phases.find((c) => c.id === p.columnId)?.name ?? '';
  const value = (p: Project, k: string): string => ({
    title: p.title, labels: p.tags.join(), progress: String(p.progress.percent).padStart(3, '0'), board: BOARD_NAME, phase: phase(p), start: p.startDate ?? '', end: p.endDate ?? '',
    deals: p.linkedDealIds.map((d) => deals[d] ?? '').join(), client: p.clientName ?? '', owner: p.memberIds.map((m) => users.find((u) => u.id === m)?.name ?? '').join(),
    id: p.id, description: p.summary, updated: p.updatedAt, created: p.createdAt, completed: p.completedOn ?? '',
  } as Record<string, string>)[k] ?? '';
  const rows = [...projects].sort((a, b) => (sort.asc ? 1 : -1) * value(a, sort.key).localeCompare(value(b, sort.key)));
  const { rows: onPage, pager } = useSlices(rows, `${sort.key}${sort.asc}`);
  const sel = picked.filter((id) => projects.some((p) => p.id === id));
  const [going, setGoing] = useState<string[]>([]); const busy = going.length > 0;
  const bulk = async (ids: string[], fn: (p: Project) => Promise<unknown>) => {
    setGoing(ids); let failed: unknown;
    try { for (const id of ids) await fn(projects.find((p) => p.id === id)!); setPicked([]); } catch (e) { failed = e; }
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
      default: return value(p, k);
    }
  };
  return (<>
    {!!error && <div className="err">Your column choice could not be saved.</div>}
    {sel.length > 0 && <div className="bar bulk"><b>{sel.length} selected</b><Saving on={busy} /><div className="grow" />
      {can('projects:update') && <Drop align="right" width={200} trigger={(t) => <button className="btn sm" disabled={busy} onClick={t}>Move to phase <Icon name="chevronDown" size={13} /></button>}>
        {(close) => <>{phases.map((c) => <button key={c.id} onClick={() => { close(); void bulk(sel, (p) => post(`/projects/${p.id}/move`, { columnId: c.id, version: p.version })); }}>{c.name}</button>)}</>}
      </Drop>}
      {can('projects:update') && <button className="btn sm" disabled={busy} onClick={() => void bulk(sel, (p) => post(`/projects/${p.id}/archive`, { version: p.version }))}>Archive</button>}
      {can('projects:delete') && <button className="btn sm" disabled={busy} onClick={async () => { if (await ask(`Delete ${sel.length === 1 ? 'this project and its' : `${sel.length} projects and their`} tasks?`)) void bulk(sel, (p) => del(`/projects/${p.id}`)); }}>Delete</button>}
      <button className="btn sm" onClick={() => setPicked([])}>Clear</button></div>}
    <div className="tablewrap"><table className="table acts cards">
      <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && sel.length === rows.length} onChange={(e) => setPicked(e.target.checked ? rows.map((p) => p.id) : [])} /></th>
        {cols.map((c) => <th key={c.key}><button className="thsort" onClick={() => setSort({ key: c.key, asc: sort.key === c.key ? !sort.asc : true })}>{c.label}{sort.key === c.key && <Icon name={sort.asc ? 'arrowUp' : 'arrowDown'} size={13} />}</button></th>)}
        <th className="rowmenu"><button className="tbtn" style={{ padding: 2 }} aria-label="Customize columns" title="Customize columns" onClick={() => setChoose(true)}><Icon name="gear" size={17} /></button></th></tr></thead>
      <tbody>{onPage.map((p) => <tr key={p.id} className={`${sel.includes(p.id) ? 'sel' : ''} ${going.includes(p.id) ? 'is-busy' : ''}`} aria-busy={going.includes(p.id)}>
        <td className="chk"><input type="checkbox" aria-label={`Select ${p.title}`} checked={sel.includes(p.id)} onChange={(e) => setPicked(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} /></td>
        {cols.map((c) => <td key={c.key} data-label={c.label}><div className="cell-in">{cell(p, c.key)}</div></td>)}
        <td className="rowmenu"><RowActions><IconAction icon={can('projects:update') ? 'pencil' : 'eye'} label={`${can('projects:update') ? 'Edit' : 'View'} ${p.title}`} onClick={() => onOpen(p)} />
          {can('projects:update') && <IconAction icon="archive" label={`Archive ${p.title}`} disabled={busy} onClick={() => void bulk([p.id], () => post(`/projects/${p.id}/archive`, { version: p.version }))} />}
          {can('projects:delete') && <IconAction danger icon="trash" label={`Delete ${p.title}`} disabled={busy} onClick={async () => { if (await ask(`Delete "${p.title}" and its tasks?`)) void bulk([p.id], () => del(`/projects/${p.id}`)); }} />}</RowActions></td>
      </tr>)}</tbody>
    </table></div>
    <Pager {...pager} />
    {rows.length === 0 && <div className="empty">No projects to show.</div>}
    {choose && <ChooseFields title="Customize columns" choices={COLUMNS} visible={visible} onSave={save} onClose={() => setChoose(false)} />}
  </>);
}
