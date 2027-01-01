'use client';
import { useState, type ReactNode } from 'react';
import { del, post } from '@/lib/api/client';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { BOARD_NAME, ChooseFields, People, Tags, isLate, shortDay, stamp, useVisible, type Choice, type Phase, type Project } from './kit';

const COLUMNS: Choice[] = [
  { key: 'title', label: 'Title', locked: true }, { key: 'labels', label: 'Labels' }, { key: 'progress', label: 'Progress' }, { key: 'board', label: 'Board' }, { key: 'phase', label: 'Phase' },
  { key: 'start', label: 'Start date' }, { key: 'end', label: 'End date' }, { key: 'deals', label: 'Deals' }, { key: 'client', label: 'Client' }, { key: 'owner', label: 'Members' },
  { key: 'id', label: 'ID', off: true }, { key: 'description', label: 'Description', off: true }, { key: 'updated', label: 'Update time', off: true }, { key: 'created', label: 'Project created', off: true }, { key: 'completed', label: 'Completed on', off: true },
];

export function ProjectList({ projects, phases, deals, late, onOpen, onChanged, onError }: {
  projects: Project[]; phases: Phase[]; deals: Record<string, string>; late: Record<string, number>; onOpen: (p: Project) => void; onChanged: () => void; onError: (e: unknown) => void;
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
  const sel = picked.filter((id) => projects.some((p) => p.id === id));
  const bulk = async (ids: string[], fn: (p: Project) => Promise<unknown>) => {
    try { for (const id of ids) await fn(projects.find((p) => p.id === id)!); setPicked([]); } catch (e) { onError(e); }
    onChanged();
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
    {sel.length > 0 && <div className="bar bulk"><b>{sel.length} selected</b><div className="grow" />
      {can('projects:update') && <Drop align="right" width={200} trigger={(t) => <button className="btn sm" onClick={t}>Move to phase <Icon name="chevronDown" size={13} /></button>}>
        {(close) => <>{phases.map((c) => <button key={c.id} onClick={() => { close(); void bulk(sel, (p) => post(`/projects/${p.id}/move`, { columnId: c.id, version: p.version })); }}>{c.name}</button>)}</>}
      </Drop>}
      {can('projects:update') && <button className="btn sm" onClick={() => void bulk(sel, (p) => post(`/projects/${p.id}/archive`, { version: p.version }))}>Archive</button>}
      {can('projects:delete') && <button className="btn sm" onClick={() => { if (confirm(`Delete ${sel.length} project(s) and their tasks?`)) void bulk(sel, (p) => del(`/projects/${p.id}`)); }}>Delete</button>}
      <button className="btn sm" onClick={() => setPicked([])}>Clear</button></div>}
    <div className="tablewrap"><table className="table acts">
      <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && sel.length === rows.length} onChange={(e) => setPicked(e.target.checked ? rows.map((p) => p.id) : [])} /></th>
        {cols.map((c) => <th key={c.key}><button className="thsort" onClick={() => setSort({ key: c.key, asc: sort.key === c.key ? !sort.asc : true })}>{c.label}{sort.key === c.key && <Icon name={sort.asc ? 'arrowUp' : 'arrowDown'} size={13} />}</button></th>)}
        <th className="rowmenu"><button className="tbtn" style={{ padding: 2 }} aria-label="Customize columns" title="Customize columns" onClick={() => setChoose(true)}><Icon name="gear" size={17} /></button></th></tr></thead>
      <tbody>{rows.map((p) => <tr key={p.id} className={sel.includes(p.id) ? 'sel' : ''}>
        <td className="chk"><input type="checkbox" aria-label={`Select ${p.title}`} checked={sel.includes(p.id)} onChange={(e) => setPicked(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} /></td>
        {cols.map((c) => <td key={c.key}><div className="cell-in">{cell(p, c.key)}</div></td>)}
        <td className="rowmenu"><Drop align="right" width={160} trigger={(t) => <button className="tbtn" style={{ padding: 2 }} aria-label={`${p.title} options`} onClick={t}><Icon name="more" size={15} /></button>}>
          {(close) => <><button onClick={() => { close(); onOpen(p); }}><Icon name="pencil" size={15} /> Open</button>
            {can('projects:update') && <button onClick={() => { close(); void bulk([p.id], () => post(`/projects/${p.id}/archive`, { version: p.version })); }}><Icon name="archive" size={15} /> Archive</button>}
            {can('projects:delete') && <button onClick={() => { close(); if (confirm(`Delete "${p.title}" and its tasks?`)) void bulk([p.id], () => del(`/projects/${p.id}`)); }}><Icon name="trash" size={15} /> Delete</button>}</>}
        </Drop></td>
      </tr>)}</tbody>
    </table></div>
    {rows.length === 0 && <div className="empty">No projects to show.</div>}
    {choose && <ChooseFields title="Customize columns" choices={COLUMNS} visible={visible} onSave={save} onClose={() => setChoose(false)} />}
  </>);
}
