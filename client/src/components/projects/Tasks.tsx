'use client';
import { ask } from '@/lib/feedback';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { del, get, post, type Page } from '@/lib/api/client';
import { IconAction, RowActions, Button, ErrorBox, Loading, Saving, Spinner } from '@/components/ui';
import { Drop, PRIORITIES, PriorityBadge, RangePicker, dayLabel, weekStartOf, iso, addDays } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { ChooseFields, People, shortDay, stamp, taskLate, today, useVisible, type Choice, type Phase, type Project, type Task } from './kit';
import { writeTask } from './writeTask';
import { TaskPanel } from './TaskPanel';

const COLUMNS: Choice[] = [
  { key: 'subject', label: 'Subject', locked: true }, { key: 'project', label: 'Project' }, { key: 'phase', label: 'Phase' }, { key: 'group', label: 'Group' }, { key: 'start', label: 'Start date' }, { key: 'due', label: 'Due date' },
  { key: 'assignees', label: 'Assignees' }, { key: 'priority', label: 'Priority' }, { key: 'notes', label: 'Notes' },
  { key: 'milestone', label: 'Milestone', off: true }, { key: 'id', label: 'ID', off: true }, { key: 'created', label: 'Add time', off: true }, { key: 'creator', label: 'Creator', off: true }, { key: 'updated', label: 'Update time', off: true }, { key: 'doneAt', label: 'Marked as done time', off: true },
];
type Period = 'all' | 'overdue' | 'today' | 'tomorrow' | 'week' | 'nextweek' | 'custom';
const PERIODS: [Period, string][] = [['overdue', 'Overdue'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', 'This week'], ['nextweek', 'Next week']];
const STATUS = [['open', 'To-do'], ['done', 'Done'], ['all', 'All tasks']] as const;
const range = (p: Period, custom: { from: string; to: string }): { dueFrom?: string; dueTo?: string } => {
  const t = new Date(); const d = (n: number, from = t) => iso(addDays(from, n)); const week = weekStartOf(t);
  if (p === 'overdue') return { dueTo: d(-1) };
  if (p === 'today') return { dueFrom: d(0), dueTo: d(0) };
  if (p === 'tomorrow') return { dueFrom: d(1), dueTo: d(1) };
  if (p === 'week') return { dueFrom: d(0, week), dueTo: d(6, week) };
  if (p === 'nextweek') return { dueFrom: d(7, week), dueTo: d(13, week) };
  if (p === 'custom') return { dueFrom: custom.from || undefined, dueTo: custom.to || undefined };
  return {};
};

function Pick({ label, value, options, onPick }: { label: string; value: string; options: (readonly [string, string])[]; onPick: (v: string) => void }) {
  return <Drop width={220} trigger={(t) => <button className={`btn ${value ? 'on' : ''}`} onClick={t}><span className="flabel">{options.find((o) => o[0] === value)?.[1] ?? label}</span> <Icon name="chevronDown" size={14} /></button>}>
    {(close) => <>{options.map(([v, l]) => <button key={v} onClick={() => { onPick(v); close(); }}>{l}{v === value && <Icon name="check" size={15} />}</button>)}</>}
  </Drop>;
}

export function Tasks({ projects, phases, onChanged, onOpenProject }: { projects: Project[]; phases: Phase[]; onChanged: () => void; onOpenProject: (p: Project) => void }) {
  const { can, me } = useMe(); const { users } = useRef_();
  const { visible, save, error: prefError } = useVisible('projects.tasks', COLUMNS);
  const [status, setStatus] = useState('open'); const [priority, setPriority] = useState(''); const [assignee, setAssignee] = useState(''); const [project, setProject] = useState(''); const [phase, setPhase] = useState('');
  const [period, setPeriod] = useState<Period>('all'); const [custom, setCustom] = useState({ from: '', to: '' });
  const [error, setError] = useState<unknown>();
  const [picked, setPicked] = useState<string[]>([]); const [modal, setModal] = useState<{ task?: Task } | null>(null); const [choose, setChoose] = useState(false);
  const [going, setGoing] = useState<string[]>([]); const busy = going.length > 0;
  const list = usePages<Task>((cursor, limit) => get<Page<Task>>('/project-tasks', { status, priority, assigneeId: assignee, projectId: project, phaseId: phase, ...range(period, custom), limit, cursor }), [status, priority, assignee, project, phase, period, custom]);
  const { items, loading, reload: load } = list; const setItems = list.setItems;
  useEffect(() => setPicked([]), [status, priority, assignee, project, phase, period, custom, list.pager.page]);
  const changed = async () => { await load(); onChanged(); };
  const each = async (ids: string[], fn: (t: Task) => Promise<unknown>) => {
    let failed: unknown; setGoing(ids);
    try { for (const id of ids) await fn(items.find((t) => t.id === id)!); setPicked([]); } catch (e) { failed = e; }
    await changed(); setGoing([]); if (failed) setError(failed);
  };
  const toggle = (t: Task) => each([t.id], () => writeTask('POST', `/project-tasks/${t.id}/${t.done ? 'undone' : 'done'}`, { version: t.version }));
  const name = (id: string) => (id === me.user.id ? me.user.name : users.find((u) => u.id === id)?.name ?? 'Deactivated user');
  const cols = COLUMNS.filter((c) => c.locked || visible[c.key]);
  const cell = (t: Task, k: string): ReactNode => {
    const p = projects.find((x) => x.id === t.projectId);
    switch (k) {
      case 'subject': return <button className={`linkish plain ${t.done ? 'struck' : ''}`} onClick={() => setModal({ task: t })}>{t.parentId ? '↳ ' : ''}{t.milestone && <Icon name="flag" size={13} />}{t.subject}</button>;
      case 'project': return p ? <button className="linkish" onClick={() => onOpenProject(p)}>{p.title}</button> : '';
      case 'phase': return phases.find((c) => c.id === t.phaseId)?.name ?? '';
      case 'group': return p?.taskGroups?.find((g) => g.id === t.groupId)?.name ?? '';
      case 'notes': return t.notesCount || '';
      case 'milestone': return t.milestone ? 'Yes' : '';
      case 'start': return t.startDate ? shortDay(t.startDate) : '';
      case 'due': return t.dueDate ? <span className={taskLate(t) ? 'late' : ''}>{t.dueDate === today() ? 'Today' : shortDay(t.dueDate)}</span> : '';
      case 'assignees': return <People ids={t.assigneeIds} users={users} />;
      case 'priority': return <PriorityBadge p={t.priority} />;
      case 'id': return t.id;
      case 'created': return stamp(t.createdAt);
      case 'creator': return name(t.createdBy);
      case 'updated': return stamp(t.updatedAt);
      case 'doneAt': return t.doneAt ? stamp(t.doneAt) : '';
      default: return '';
    }
  };
  return (<>
    <div className="bar">
      {can('projects:create') && <Button variant="primary" onClick={() => setModal({})}><Icon name="plus" size={16} /> Task</Button>}
      <div className="grow" />
      <span className="count"><button className="tbtn" style={{ padding: 2 }} onClick={() => void load()} disabled={loading} aria-label="Refresh" title="Refresh">{loading && items.length ? <Spinner size={16} /> : <Icon name="refresh" size={17} />}</button><b>{list.seen}{list.more ? '+' : ''} task{list.seen === 1 ? '' : 's'}</b></span>
      <Pick label="To-do" value={status} options={[...STATUS]} onPick={setStatus} />
      <Pick label="Priority" value={priority} options={[['', 'Any priority'], ...PRIORITIES.map((p) => [p.key, p.label] as const)]} onPick={setPriority} />
      <Pick label="Assignee" value={assignee} options={[['', 'Any assignee'], ['me', `${me.user.name} (you)`], ...users.filter((u) => u.id !== me.user.id).map((u) => [u.id, u.name] as const)]} onPick={setAssignee} />
    </div>
    <div className="bar">
      <div className="periods" role="group" aria-label="Due date">
        {PERIODS.map(([k, l]) => <button key={k} className={period === k ? 'on' : ''} aria-pressed={period === k} onClick={() => setPeriod(period === k ? 'all' : k)}>{l}</button>)}
        <Drop width={590} trigger={(t) => <button className={period === 'custom' ? 'on' : ''} onClick={t}>{period === 'custom' && custom.from ? `${dayLabel(custom.from)} – ${dayLabel(custom.to || custom.from)}` : 'Select period'} <Icon name="chevronDown" size={13} /></button>}>
          {(close) => <RangePicker from={custom.from} to={custom.to} onCancel={close} onApply={(from, to) => { setCustom({ from, to }); setPeriod('custom'); close(); }} />}
        </Drop>
        {period !== 'all' && <button aria-label="Clear the period" onClick={() => setPeriod('all')}><Icon name="x" size={13} /></button>}
      </div>
      <div className="grow" />
      <Pick label="Open projects" value={project} options={[['', 'Open projects'], ...projects.map((p) => [p.id, p.title] as const)]} onPick={setProject} />
      <Pick label="Phase" value={phase} options={[['', 'Any phase'], ...phases.map((c) => [c.id, c.name] as const)]} onPick={setPhase} />
    </div>
    <ErrorBox error={error ?? list.error} />
    {!!prefError && <div className="err">Your column choice could not be saved.</div>}
    {picked.length > 0 && <div className="bar bulk"><b>{picked.length} selected</b><Saving on={busy} /><div className="grow" />
      {can('projects:update') && <button className="btn sm" disabled={busy} onClick={() => void each(picked, (t) => post(`/project-tasks/${t.id}/done`, { version: t.version }))}>Mark as done</button>}
      {can('projects:delete') && <button className="btn sm" disabled={busy} onClick={async () => { if (await ask(picked.length === 1 ? 'Delete this task?' : `Delete ${picked.length} tasks?`)) void each(picked, (t) => del(`/project-tasks/${t.id}`)); }}>Delete</button>}
      <button className="btn sm" onClick={() => setPicked([])}>Clear</button></div>}
    <div className={`tablewrap updating ${loading && items.length && !busy ? 'on' : ''}`} aria-busy={loading}><table className="table acts cards">
      <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" checked={items.length > 0 && picked.length === items.length} onChange={(e) => setPicked(e.target.checked ? items.map((t) => t.id) : [])} /></th><th className="c-done">Done</th>
        {cols.map((c) => <th key={c.key}>{c.label}</th>)}
        <th className="rowmenu"><button className="tbtn" style={{ padding: 2 }} aria-label="Customize columns" title="Customize columns" onClick={() => setChoose(true)}><Icon name="gear" size={17} /></button></th></tr></thead>
      <tbody>{items.map((t) => <tr key={t.id} className={`${picked.includes(t.id) ? 'sel' : ''} ${t.done ? 'is-done' : ''} ${going.includes(t.id) ? 'is-busy' : ''}`}>
        <td className="chk"><input type="checkbox" aria-label={`Select ${t.subject}`} checked={picked.includes(t.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, t.id] : picked.filter((x) => x !== t.id))} /></td>
        <td className="c-done" data-label="Done"><input type="checkbox" className="round" aria-label={`Done: ${t.subject}`} checked={t.done} disabled={!can('projects:update') || busy} onChange={() => void toggle(t)} /></td>
        {cols.map((c) => <td key={c.key} data-label={c.label}><div className="cell-in">{cell(t, c.key)}</div></td>)}
        <td className="rowmenu"><RowActions><IconAction icon={can('projects:update') ? 'pencil' : 'eye'} label={`${can('projects:update') ? 'Edit' : 'View'} ${t.subject}`} onClick={() => setModal({ task: t })} />
          {can('projects:delete') && <IconAction danger icon="trash" label={`Delete ${t.subject}`} disabled={busy} onClick={async () => { if (await ask('Delete this task?')) void each([t.id], () => del(`/project-tasks/${t.id}`)); }} />}</RowActions></td>
      </tr>)}</tbody>
    </table></div>
    {!loading && items.length === 0 && <div className="empty">No tasks match.</div>}
    {loading && items.length === 0 && <Loading />}
    <Pager {...list.pager} />
    {modal && <TaskPanel task={modal.task} siblings={items} defaults={{ projectId: project || undefined }} projects={projects} phases={phases} onClose={() => setModal(null)} onChanged={() => void changed()} onOpenProject={onOpenProject} />}
    {choose && <ChooseFields title="Customize columns" choices={COLUMNS} visible={visible} onSave={save} onClose={() => setChoose(false)} />}
  </>);
}
