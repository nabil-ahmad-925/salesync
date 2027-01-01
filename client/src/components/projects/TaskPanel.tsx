'use client';
import { createPortal } from 'react-dom';
import { ask } from '@/lib/feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { IconAction, RowActions, Button, ErrorBox, Loading, Spinner, dateTime, useAction } from '@/components/ui';
import { Drop, PRIORITIES } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import type { TaskNote } from '@shared/types/project-task';
import { writeTask } from './writeTask';
import { DateInput, People, PeoplePicker, all, taskLate, type Phase, type Project, type Task } from './kit';

export interface TaskDefaults { projectId?: string }
type TabId = 'notes' | 'subtasks' | 'deps';
interface Props {
  task?: Task; defaults?: TaskDefaults; projects: Project[]; phases: Phase[];
  siblings?: Task[];
  onClose: () => void; onChanged: () => void; onOpenProject?: (p: Project) => void;
}

const formOf = (task: Task | undefined, defaults: TaskDefaults | undefined, projects: Project[]) => {
  const projectId = task?.projectId ?? defaults?.projectId ?? '';
  return {
    subject: task?.subject ?? '', projectId, phaseId: task ? task.phaseId ?? '' : projects.find((p) => p.id === projectId)?.columnId ?? '', groupId: task?.groupId ?? '',
    assigneeIds: task?.assigneeIds ?? [], priority: task?.priority ?? '', startDate: task?.startDate ?? '', dueDate: task?.dueDate ?? '',
    description: task?.description ?? '', milestone: task?.milestone ?? false, done: task?.done ?? false,
  };
};

export function TaskPanel({ task, defaults, projects, phases, siblings, onClose, onChanged, onOpenProject }: Props) {
  const { can } = useMe(); const { users } = useRef_(); const a = useAction();
  const [cur, setCur] = useState(task);
  const [f, setF] = useState(() => formOf(task, defaults, projects));
  const clean = useRef(JSON.stringify(f));
  const [tab, setTab] = useState<TabId>('notes');
  const [family, setFamily] = useState<Task[]>([]); const [familyState, setFamilyState] = useState<'loading' | 'ready' | 'failed'>('loading'); const [groupName, setGroupName] = useState<string | null>(null); const [doing, setDoing] = useState('');
  const [groups, setGroups] = useState(() => projects.find((p) => p.id === f.projectId)?.taskGroups ?? []);
  const write = can('projects:update');
  const project = projects.find((p) => p.id === f.projectId);
  const dirty = () => JSON.stringify(f) !== clean.current;
  const leave = async (then: () => void) => { if (!dirty() || await ask('Discard your unsaved changes?')) then(); };
  const show = (t: Task) => { const next = formOf(t, undefined, projects); clean.current = JSON.stringify(next); setCur(t); setF(next); a.setError(undefined); };

  const box = useRef<HTMLDivElement>(null);
  const close = useRef(() => leave(onClose)); close.current = () => leave(onClose);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && box.current === [...document.querySelectorAll('.overlay')].at(-1) && close.current(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);

  const loadFamily = useCallback(async () => setFamily(f.projectId ? await all<Task>('/project-tasks', { projectId: f.projectId, status: 'all' }) : []), [f.projectId]);
  useEffect(() => { let live = true; setFamilyState('loading'); loadFamily().then(() => live && setFamilyState('ready')).catch(() => live && setFamilyState('failed')); return () => { live = false; }; }, [loadFamily]);
  useEffect(() => { const before = document.activeElement as HTMLElement | null; if (!box.current?.contains(before)) box.current?.querySelector<HTMLElement>('.tpanel')?.focus({ preventScroll: true }); return () => before?.focus?.({ preventScroll: true }); }, []);
  useEffect(() => {
    setGroups(projects.find((p) => p.id === f.projectId)?.taskGroups ?? []);
    if (f.projectId) void get<Project>(`/projects/${f.projectId}`).then((p) => setGroups(p.taskGroups ?? [])).catch(() => undefined /* the groups already in the list are used */);
  }, [f.projectId]);

  const at = siblings?.findIndex((t) => t.id === cur?.id) ?? -1;
  const step = (n: number) => { const t = siblings![at + n]!; leave(() => { show(family.find((x) => x.id === t.id) ?? t); }); };
  const badDates = !!f.startDate && !!f.dueDate && f.startDate > f.dueDate;
  const save = () => { setDoing('save'); return a.run(async () => {
    const body = { subject: f.subject.trim(), phaseId: f.phaseId || null, groupId: f.groupId || null, assigneeIds: f.assigneeIds, priority: f.priority || null, startDate: f.startDate || null, dueDate: f.dueDate || null,
      description: f.description, milestone: f.milestone, done: f.done };
    const saved = cur ? await writeTask('PATCH', `/project-tasks/${cur.id}`, { ...body, version: cur.version }) : await writeTask('POST', '/project-tasks', { ...body, projectId: f.projectId });
    if (!saved) return;
    onChanged(); onClose();
  }); };
  const addGroup = () => {
    const name = groupName?.trim(); if (!name) return;
    setDoing('group'); void a.run(async () => {
      const now = await get<Project>(`/projects/${f.projectId}`);
      const next = await patch<Project>(`/projects/${f.projectId}`, { taskGroups: [...(now.taskGroups ?? []), { name }], version: now.version });
      setGroups(next.taskGroups); setF((x) => ({ ...x, groupId: next.taskGroups.at(-1)!.id })); setGroupName(null); onChanged();
    });
  };
  const parent = cur?.parentId ? family.find((t) => t.id === cur.parentId) : undefined;
  const subtasks = cur ? family.filter((t) => t.parentId === cur.id) : [];
  const changed = async () => { await loadFamily(); onChanged(); };

  return createPortal(
    <div ref={box} className="overlay sidepanel" onMouseDown={(e) => e.target === e.currentTarget && leave(onClose)}>
      <div className="tp-side">
        <button aria-label="Close" title="Close" onClick={() => leave(onClose)}><Icon name="x" size={18} /></button>
        {siblings && cur && <><button aria-label="Previous task" title="Previous task" disabled={at <= 0} onClick={() => step(-1)}><Icon name="chevronUp" size={18} /></button>
          <button aria-label="Next task" title="Next task" disabled={at < 0 || at >= siblings.length - 1} onClick={() => step(1)}><Icon name="chevronDown" size={18} /></button></>}
      </div>
      <div className="tpanel" role="dialog" aria-modal="true" tabIndex={-1} aria-label={cur ? cur.subject : 'Add task'}>
        <div className="tp-top">
          <span className="on"><Icon name="check" size={16} /> {f.subject || 'New task'}</span>
          {project && (onOpenProject ? <button onClick={() => leave(() => { onClose(); onOpenProject(project); })}><Icon name="projects" size={16} /> {project.title}</button> : <span><Icon name="projects" size={16} /> {project.title}</span>)}
        </div>
        <div className="tp-title"><Icon name={f.milestone ? 'flag' : 'note'} size={24} />
          <input aria-label="Subject" placeholder="Task subject" value={f.subject} maxLength={300} disabled={!write} autoFocus={!cur} onChange={(e) => setF({ ...f, subject: e.target.value })} /></div>
        <div className="tp-body">
          <div className="tp-details">
            <ErrorBox error={a.error} />
            <div className="tp-h"><b>Task details</b><div style={{ flex: 1 }} />
              <label className="mswitch" title="A milestone marks an important point in the project"><input type="checkbox" role="switch" checked={f.milestone} disabled={!write} onChange={(e) => setF({ ...f, milestone: e.target.checked })} /><i />Set as milestone</label></div>
            {cur?.parentId && <p className="muted">Subtask of {parent ? <button className="linkish" onClick={() => leave(() => show(parent))}>{parent.subject}</button> : 'another task'}</p>}
            <fieldset disabled={!write} className="bare">
              <div className="field"><label>Assignees (optional)</label><PeoplePicker value={f.assigneeIds} users={users} max={10} placeholder="Nobody assigned" onChange={(assigneeIds) => setF({ ...f, assigneeIds })} /></div>
              <div className="field"><label htmlFor="tp-priority">Priority (optional)</label><select id="tp-priority" style={{ width: 'auto', alignSelf: 'flex-start' }} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as typeof f.priority })}><option value="">Priority</option>{PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></div>
              <div className="row">
                <div className="field"><label htmlFor="tp-start">Start date (optional)</label><input id="tp-start" type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></div>
                <div className="field"><label htmlFor="tp-due">Due date (optional)</label><input id="tp-due" type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>
              </div>
              {badDates && <div className="err">The start date is after the due date.</div>}
              <div className="field"><label htmlFor="tp-project">Project</label><select id="tp-project" value={f.projectId} disabled={!!cur} onChange={(e) => setF({ ...f, projectId: e.target.value, groupId: '', phaseId: projects.find((p) => p.id === e.target.value)?.columnId ?? '' })}>
                <option value="">Choose a project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></div>
              <div className="field"><label htmlFor="tp-phase">Phase</label><select id="tp-phase" value={f.phaseId} disabled={!f.projectId} onChange={(e) => setF({ ...f, phaseId: e.target.value })}><option value="">Phase unassigned</option>{phases.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
              <div className="field"><label htmlFor="tp-group">Group</label><select id="tp-group" value={f.groupId} disabled={!f.projectId} onChange={(e) => (e.target.value === '+' ? setGroupName('') : setF({ ...f, groupId: e.target.value }))}>
                <option value="">Ungrouped</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="+">+ New group…</option></select>
                {groupName !== null && <div className="addline"><input autoFocus aria-label="Name of the new group" placeholder="Name of the new group" maxLength={80} value={groupName} onChange={(e) => setGroupName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addGroup(); } if (e.key === 'Escape') { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setGroupName(null); } }} />
                  <Button small variant="primary" busy={a.busy && doing === 'group'} disabled={a.busy || !groupName.trim()} onClick={addGroup}>Add</Button><Button small onClick={() => setGroupName(null)}>Cancel</Button></div>}</div>
              <div className="field"><label htmlFor="tp-description">Description</label><textarea id="tp-description" value={f.description} maxLength={5000} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
            </fieldset>
          </div>
          <div className="tp-extra">
            <div className="ptabs" role="tablist">
              <button role="tab" aria-selected={tab === 'notes'} className={tab === 'notes' ? 'on' : ''} onClick={() => setTab('notes')}><Icon name="note" size={15} /> Notes</button>
              <button role="tab" aria-selected={tab === 'subtasks'} className={tab === 'subtasks' ? 'on' : ''} onClick={() => setTab('subtasks')}><Icon name="list" size={15} /> Subtasks{subtasks.length > 0 && <small>{subtasks.length}</small>}</button>
              <button role="tab" aria-selected={tab === 'deps'} className={tab === 'deps' ? 'on' : ''} onClick={() => setTab('deps')}><Icon name="merge" size={15} /> Dependencies{!!cur?.dependsOn?.length && <small>{cur.dependsOn.length}</small>}</button>
            </div>
            {!cur ? <p className="muted">Save the task first, then add notes, subtasks and dependencies.</p> : <>
              {tab !== 'notes' && familyState === 'loading' && <Loading small label="Loading this project’s tasks…" />}{tab !== 'notes' && familyState === 'failed' && <p className="muted" role="alert">This project’s tasks could not be loaded.</p>}
              {tab === 'notes' && <Notes key={cur.id} task={cur} onChanged={onChanged} />}
              {tab === 'subtasks' && familyState === 'ready' && (cur.parentId ? <p className="muted">A subtask cannot have subtasks of its own.</p> : <Subtasks task={cur} subtasks={subtasks} onOpen={(t) => leave(() => show(t))} onChanged={changed} />)}
              {tab === 'deps' && familyState === 'ready' && <Dependencies task={cur} family={family} onOpen={(t) => leave(() => show(t))} onSaved={(t) => { setCur(t); void changed(); }} />}
            </>}
          </div>
        </div>
        <div className="tp-foot">
          {cur && can('projects:delete') && <button className="btn icon" aria-label="Delete task" title="Delete task" disabled={a.busy} onClick={async () => { if (!await ask(subtasks.length ? `Delete this task and its ${subtasks.length === 1 ? 'subtask' : `${subtasks.length} subtasks`}?` : 'Delete this task?')) return; setDoing('delete'); void a.run(async () => { await del(`/project-tasks/${cur.id}`); onChanged(); onClose(); }); }}>{a.busy && doing === 'delete' ? <Spinner size={16} /> : <Icon name="trash" size={16} />}</button>}
          <div style={{ flex: 1 }} />
          <label className="menu-check"><input type="checkbox" checked={f.done} disabled={!write} onChange={(e) => setF({ ...f, done: e.target.checked })} /> Mark as done</label>
          <Button onClick={() => leave(onClose)}>Cancel</Button>
          {write && <Button variant="primary" busy={a.busy && doing === 'save'} disabled={a.busy || !f.subject.trim() || !f.projectId || badDates} onClick={save}>Save</Button>}
        </div>
      </div>
    </div>, document.body);
}

function Notes({ task, onChanged }: { task: Task; onChanged: () => void }) {
  const { can, me } = useMe(); const { users } = useRef_(); const a = useAction();
  const [notes, setNotes] = useState<TaskNote[]>(); const [next, setNext] = useState<string>(); const [text, setText] = useState(''); const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const load = useCallback(async (cursor?: string) => {
    const page = await get<Page<TaskNote>>(`/project-tasks/${task.id}/notes`, { limit: 50, cursor });
    setNotes((x) => (cursor ? [...(x ?? []), ...page.items] : page.items)); setNext(page.nextCursor ?? undefined);
  }, [task.id]);
  useEffect(() => { void a.run(() => load()); }, [load]);
  const after = async () => { await load(); onChanged(); };
  const url = `/project-tasks/${task.id}/notes`;
  return <>
    <ErrorBox error={a.error} />
    {can('projects:update') && <><textarea className="notebox" value={text} maxLength={5000} placeholder="Take a note…" aria-label="New note" onChange={(e) => setText(e.target.value)} />
      <div className="actions" style={{ marginTop: 6, marginBottom: 12 }}><Button small variant="primary" busy={a.busy} disabled={!text.trim()} onClick={() => a.run(async () => { await post(url, { content: text.trim() }); setText(''); await after(); })}>Add note</Button></div></>}
    {!notes && !a.error && <Loading small label="Loading notes…" />}
    {notes?.length === 0 && <p className="muted">No notes yet.</p>}
    {notes?.map((n) => {
      const mine = can('projects:update') && (n.authorId === me.user.id || can('projects:delete'));
      return <div key={n.id} className="note-item">
        <div className="meta"><span>{users.find((u) => u.id === n.authorId)?.name ?? (n.authorId === me.user.id ? me.user.name : 'Deactivated user')} · {dateTime(n.createdAt)}</span><div style={{ flex: 1 }} />
          {mine && <RowActions><IconAction icon="pencil" label="Edit note" onClick={() => setEdit({ id: n.id, text: n.content })} />
            <IconAction danger icon="trash" label="Delete note" disabled={a.busy} onClick={async () => { if (await ask('Delete this note?')) void a.run(async () => { await del(`${url}/${n.id}`); await after(); }); }} /></RowActions>}</div>
        {edit?.id === n.id ? <><textarea className="notebox" aria-label="Edit note" value={edit.text} maxLength={5000} autoFocus onChange={(e) => setEdit({ id: n.id, text: e.target.value })} />
          <div className="actions" style={{ marginTop: 6 }}><Button small onClick={() => setEdit(null)}>Cancel</Button><Button small variant="primary" busy={a.busy} disabled={!edit.text.trim()} onClick={() => a.run(async () => { await patch(`${url}/${n.id}`, { content: edit.text.trim() }); setEdit(null); await after(); })}>Save note</Button></div></>
          : <div className="body">{n.content}</div>}
      </div>;
    })}
    {next && <Button small busy={a.busy} onClick={() => void a.run(() => load(next))}>Older notes</Button>}
  </>;
}

function Subtasks({ task, subtasks, onOpen, onChanged }: { task: Task; subtasks: Task[]; onOpen: (t: Task) => void; onChanged: () => Promise<void> }) {
  const { can } = useMe(); const { users } = useRef_(); const a = useAction();
  const [subject, setSubject] = useState(''); const write = can('projects:update');
  const run = (fn: () => Promise<unknown>) => a.run(async () => { try { await fn(); } finally { await onChanged(); } });
  const add = () => subject.trim() && run(async () => { if (await writeTask('POST', '/project-tasks', { projectId: task.projectId, parentId: task.id, phaseId: task.phaseId, groupId: task.groupId, subject: subject.trim() })) setSubject(''); });
  return <>
    <ErrorBox error={a.error} />
    {subtasks.map((t) => <div key={t.id} className="subrow">
      <div className="subcard">
        <input type="checkbox" className="round" aria-label={`Done: ${t.subject}`} checked={t.done} disabled={!write || a.busy} onChange={() => run(() => writeTask('POST', `/project-tasks/${t.id}/${t.done ? 'undone' : 'done'}`, { version: t.version }))} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <button className={`linkish plain ${t.done ? 'struck' : ''} ${taskLate(t) ? 'late' : ''}`} onClick={() => onOpen(t)}>{t.subject}</button>
          <div className="subdates">
            <DateInput aria-label={`Start date of ${t.subject}`} value={t.startDate} max={t.dueDate ?? undefined} disabled={!write || a.busy} onSave={(startDate) => void run(() => patch(`/project-tasks/${t.id}`, { startDate, version: t.version }))} />
            <span>–</span>
            <DateInput aria-label={`Due date of ${t.subject}`} value={t.dueDate} min={t.startDate ?? undefined} disabled={!write || a.busy} onSave={(dueDate) => void run(() => patch(`/project-tasks/${t.id}`, { dueDate, version: t.version }))} />
          </div>
        </div>
        <People ids={t.assigneeIds} users={users} />
      </div>
      {can('projects:delete') && <button className="tbtn" aria-label={`Delete ${t.subject}`} disabled={a.busy} onClick={async () => await ask(`Delete the subtask "${t.subject}"?`) && run(() => del(`/project-tasks/${t.id}`))}><Icon name="trash" size={16} /></button>}
    </div>)}
    {subtasks.length === 0 && <p className="muted">No subtasks yet.</p>}
    {can('projects:create') && <div className="addline"><input placeholder="New subtask" aria-label="New subtask" value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><Button small busy={a.busy} disabled={!subject.trim()} onClick={add}><Icon name="plus" size={13} /> Subtask</Button></div>}
  </>;
}

function Dependencies({ task, family, onOpen, onSaved }: { task: Task; family: Task[]; onOpen: (t: Task) => void; onSaved: (t: Task) => void }) {
  const { can } = useMe(); const a = useAction(); const write = can('projects:update');
  const on = task.dependsOn ?? [];
  const before = on.map((id) => family.find((t) => t.id === id)).filter((t): t is Task => !!t);
  const after = family.filter((t) => t.dependsOn?.includes(task.id));
  const free = family.filter((t) => t.id !== task.id && !on.includes(t.id));
  const set = (ids: string[]) => a.run(async () => onSaved(await patch<Task>(`/project-tasks/${task.id}`, { dependsOn: ids, version: task.version })));
  const row = (t: Task, remove?: () => void) => <div key={t.id} className="taskline"><Icon name={t.done ? 'check' : 'clock'} size={15} /><button className={`linkish plain ${t.done ? 'struck' : ''}`} onClick={() => onOpen(t)}>{t.subject}</button><div style={{ flex: 1 }} />
    {remove && <button className="tbtn" aria-label={`Remove dependency on ${t.subject}`} disabled={a.busy} onClick={remove}><Icon name="x" size={14} /></button>}</div>;
  return <>
    <ErrorBox error={a.error} />
    <h4>Waits for {a.busy && <Spinner size={14} />}</h4>
    {before.length === 0 && <p className="muted">Nothing. This task can start at any time.</p>}
    {before.map((t) => row(t, write ? () => set(on.filter((x) => x !== t.id)) : undefined))}
    {write && <select aria-label="Add a task this one waits for" value="" disabled={a.busy || free.length === 0 || on.length >= 20} onChange={(e) => e.target.value && set([...on.filter((id) => family.some((t) => t.id === id)), e.target.value])} style={{ marginTop: 8 }}>
      <option value="">{free.length ? '+ Add a task it waits for' : 'No other tasks in this project'}</option>{free.map((t) => <option key={t.id} value={t.id}>{t.subject}</option>)}</select>}
    <h4>Holds up</h4>
    {after.length === 0 ? <p className="muted">No task is waiting for this one.</p> : after.map((t) => row(t))}
  </>;
}
