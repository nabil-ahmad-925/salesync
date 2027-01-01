'use client';
import { ask } from '@/lib/feedback';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { del, get, patch, post, uploadFile, type Page } from '@/lib/api/client';
import { Button, IconAction, ErrorBox, Field, Loading, Modal, Saving, dateTime, useAction } from '@/components/ui';
import { LinkPicker, type Ref } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { errorMessage } from '@/lib/hooks';
import { useMore } from '@/lib/paging';
import { webAddress } from '@/lib/problems';
import type { ProjectComment } from '@shared/types/project-board';
import { People, PeoplePicker, all, shortDay, taskLate, today, useDealNames, type Phase, type Project, type Task } from './kit';
import { TaskPanel } from './TaskPanel';
import { writeTask } from './writeTask';

const DEALS = ['deals' as const];
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export function NewProject({ phases, columnId, onClose, onSaved }: { phases: Phase[]; columnId?: string; onClose: () => void; onSaved: () => void }) {
  const a = useAction(); const { me } = useMe(); const { users } = useRef_();
  const [f, setF] = useState({ title: '', columnId: columnId ?? phases[0]?.id ?? '', clientName: '', summary: '', startDate: '', endDate: '', tags: '', memberIds: [me.user.id] });
  const [deals, setDeals] = useState<Ref[]>([]);
  const badDates = !!f.startDate && !!f.endDate && f.startDate > f.endDate;
  return <Modal title="Add project" onClose={onClose}><ErrorBox error={a.error} />
    <Field label="Title"><input value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
    <div className="row"><Field label="Board"><input value="Projects" disabled /></Field><Field label="Phase"><select value={f.columnId} onChange={(e) => setF({ ...f, columnId: e.target.value })}>{phases.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field></div>
    <div className="field"><label>Deals</label><LinkPicker kinds={DEALS} multi value={deals} onChange={setDeals} placeholder="Link deals" icon="dollar" /></div>
    <Field label="Client"><input value={f.clientName} maxLength={200} onChange={(e) => setF({ ...f, clientName: e.target.value })} /></Field>
    <div className="field"><label>Members</label><PeoplePicker value={f.memberIds} users={users} placeholder="Nobody" onChange={(memberIds) => setF({ ...f, memberIds })} /></div>
    <div className="row"><Field label="Start date"><input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field><Field label="End date"><input type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field></div>
    {badDates && <div className="err">The start date is after the end date.</div>}
    <Field label="Labels (comma separated)"><input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
    <Field label="Description"><textarea value={f.summary} maxLength={1000} onChange={(e) => setF({ ...f, summary: e.target.value })} /></Field>
    <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.title.trim() || !f.columnId || badDates} onClick={() => a.run(async () => {
      await post('/projects', { columnId: f.columnId, title: f.title.trim(), clientName: f.clientName || null, summary: f.summary, startDate: f.startDate || null, endDate: f.endDate || null, tags: list(f.tags), memberIds: f.memberIds, linkedDealIds: deals.map((d) => d.id) });
      onSaved();
    })}>Save</Button></div></Modal>;
}

type TabId = 'tasks' | 'checklist' | 'comments' | 'links' | 'credentials' | 'files';
const TABS: [TabId, string][] = [['tasks', 'Tasks'], ['checklist', 'Checklist'], ['comments', 'Comments'], ['links', 'Links & videos'], ['credentials', 'Credentials'], ['files', 'Files']];

type InfoState = 'typing' | 'saving' | 'saved' | { error: string };
const INFO_NOTE = { typing: 'Not saved yet', saving: 'Saving…', saved: 'Saved' };

function InfoLine({ label, state, children }: { label: string; state?: InfoState; children: ReactNode }) {
  const bad = typeof state === 'object';
  return <div className="field" role="group" aria-label={label}>
    <label>{label}<span className={`infostate ${bad ? 'bad' : state ?? ''}`} role="status">{bad ? 'Not saved' : state && INFO_NOTE[state]}</span></label>
    {children}{bad && <div className="fielderr" role="alert">{state.error}</div>}</div>;
}

function InfoText({ label, start, kind = 'text', max, state, parse, check, onState, onSave }: {
  label: string; start: string; kind?: 'text' | 'area' | 'date' | 'url'; max?: number; state?: InfoState;
  parse: (text: string) => unknown; check?: (text: string) => string | null; onState: (s: InfoState | undefined) => void; onSave: (value: unknown) => Promise<boolean>;
}) {
  const [text, setText] = useState(start); const now = useRef(start); const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sent = useRef<string | null>(JSON.stringify(parse(start)));
  useEffect(() => () => clearTimeout(timer.current), []);
  const commit = async (leaving: boolean) => {
    clearTimeout(timer.current);
    const problem = check?.(now.current);
    if (problem) { if (leaving) onState({ error: problem }); return; }
    const value = parse(now.current); const key = JSON.stringify(value);
    if (key === sent.current) { if (state === 'typing' || typeof state === 'object') onState(undefined); return; }
    sent.current = key;
    if (!await onSave(value) && sent.current === key) sent.current = null;
  };
  const change = (v: string) => { now.current = v; setText(v); onState('typing'); clearTimeout(timer.current); timer.current = setTimeout(() => void commit(false), 900); };
  const leave = () => { if (kind === 'url' && now.current.trim()) { now.current = webAddress(now.current) ?? ''; setText(now.current); } void commit(true); };
  return <InfoLine label={label} state={state}>{kind === 'area'
    ? <textarea aria-label={label} value={text} maxLength={max} onChange={(e) => change(e.target.value)} onBlur={leave} />
    : <input aria-label={label} type={kind === 'date' ? 'date' : 'text'} inputMode={kind === 'url' ? 'url' : undefined} value={text} maxLength={max} onChange={(e) => change(e.target.value)} onBlur={leave} onKeyDown={(e) => { if (e.key === 'Enter') leave(); }} />}</InfoLine>;
}

const badAddress = (v: string) => { const w = webAddress(v); if (!w) return null; try { return /^https?:$/.test(new URL(w).protocol) && new URL(w).hostname.includes('.') ? null : 'Enter a web address, such as https://example.com.'; } catch { return 'Enter a web address, such as https://example.com.'; } };
const badDate = (v: string) => (v && v < '1900' ? 'Enter the full year.' : null);

export function ProjectDetail({ project, phases, projects, onClose, onChanged }: { project: Project; phases: Phase[]; projects: Project[]; onClose: () => void; onChanged: (saved?: Project) => void }) {
  const { can } = useMe(); const { users } = useRef_(); const a = useAction();
  const [p, setP] = useState(project); const [tab, setTab] = useState<TabId>('tasks');
  const latest = useRef(project); const queue = useRef<Promise<unknown>>(Promise.resolve());
  const take = (n: Project) => { latest.current = n; setP(n); onChanged(n); };
  // One change at a time, each with the version the one before it returned.
  const inTurn = (fn: () => Promise<void>) => { const next = queue.current.then(fn); queue.current = next.catch(() => undefined); return next; };
  const send = (body: Record<string, unknown> | ((now: Project) => Record<string, unknown>)) => inTurn(async () => take(await patch<Project>(`/projects/${p.id}`, { ...(typeof body === 'function' ? body(latest.current) : body), version: latest.current.version })));
  const save = (body: Parameters<typeof send>[0]) => a.run(() => send(body));
  const act = (path: string, body: Record<string, unknown>) => a.run(() => inTurn(async () => take(await post<Project>(`/projects/${p.id}/${path}`, { ...body, version: latest.current.version }))));

  const [info, setInfo] = useState<Record<string, InfoState | undefined>>({}); const infoNow = useRef(info); const turn = useRef<Record<string, number>>({});
  const mark = (key: string, state: InfoState | undefined) => { infoNow.current = { ...infoNow.current, [key]: state }; setInfo(infoNow.current); };
  const saveInfo = async (key: keyof Project, value: unknown, also?: Partial<Project>) => {
    const n = turn.current[key] = (turn.current[key] ?? 0) + 1; mark(key, 'saving');
    // Typing again while this is on its way leaves the field marked as not saved yet.
    const settle = (state: InfoState) => { if (turn.current[key] === n && infoNow.current[key] === 'saving') mark(key, state); };
    try { await send({ ...also, [key]: value }); settle('saved'); return true; } catch (e) { settle({ error: errorMessage(e) }); return false; }
  };
  // The two dates are checked and sent together, so both can be moved past each other.
  const dates = useRef({ startDate: project.startDate ?? '', endDate: project.endDate ?? '' });
  const date = (key: 'startDate' | 'endDate') => ({
    state: info[key], parse: (t: string) => t || null, onState: (x: InfoState | undefined) => mark(key, x),
    check: (t: string) => {
      dates.current = { ...dates.current, [key]: t }; const { startDate, endDate } = dates.current;
      return badDate(t) ?? (startDate && endDate && startDate > endDate ? (key === 'startDate' ? 'The start date is after the end date.' : 'The end date is before the start date.') : null);
    },
    onSave: async () => {
      const other = key === 'startDate' ? 'endDate' : 'startDate'; const waiting = typeof infoNow.current[other] === 'object' && !badDate(dates.current[other]);
      const own = await saveInfo(key, dates.current[key] || null, waiting ? { [other]: dates.current[other] || null } : undefined);
      if (own && waiting && typeof infoNow.current[other] === 'object') mark(other, 'saved');
      return own;
    },
  });
  const text = (key: keyof Project, parse: (t: string) => unknown, check?: (t: string) => string | null) => ({ state: info[key], parse, check, onState: (x: InfoState | undefined) => mark(key, x), onSave: (v: unknown) => saveInfo(key, v) });
  const close = async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await queue.current;
    if (Object.values(infoNow.current).some((x) => typeof x === 'object') && !await ask('Some project details were not saved. Close anyway?')) return;
    onClose();
  };
  const refresh = () => a.run(async () => take(await get<Project>(`/projects/${p.id}`)));
  const write = can('projects:update') && !p.isArchived;
  const pending = Math.max(0, p.taskCount - p.doneTaskCount); const held = !p.completedOn && pending > 0;
  const dealNames = useDealNames(p.linkedDealIds);
  const deals: Ref[] = p.linkedDealIds.map((id) => ({ kind: 'deals', id, name: dealNames[id] ?? '' }));
  return (
    <Modal title={p.title} onClose={() => void close()} wide>
      <ErrorBox error={a.error} />
      <div className="bar" data-noguard>
        <select aria-label="Phase" value={p.columnId} disabled={!write || a.busy} onChange={(e) => act('move', { columnId: e.target.value })}>{phases.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        {p.completedOn ? <span className="dflag done"><Icon name="check" size={14} /> Completed {shortDay(p.completedOn)}</span> : null}
        {p.isArchived && <span className="chip">Archived</span>}
        <div className="grow" /><Saving on={a.busy} />
        {write && held && <span className="muted">{pending} {pending === 1 ? 'task' : 'tasks'} pending</span>}
        {write && <Button small disabled={a.busy || held} title={held ? 'Finish or delete the pending tasks first' : undefined} onClick={() => save({ completedOn: p.completedOn ? null : today() })}>{p.completedOn ? 'Reopen' : 'Mark as completed'}</Button>}
        {can('projects:update') && !p.isArchived && <Button small disabled={a.busy} onClick={() => act('archive', {})}>Archive</Button>}
        {can('projects:update') && p.isArchived && <Button small disabled={a.busy} onClick={() => act('unarchive', {})}>Unarchive</Button>}
        {can('projects:delete') && <Button small variant="danger" disabled={a.busy} onClick={async () => { if (await ask(`Delete "${p.title}" and its tasks?`)) void a.run(async () => { await del(`/projects/${p.id}`); onChanged(); onClose(); }); }}>Delete</Button>}
      </div>
      <div className="pdetail">
        <fieldset className="bare" data-noguard disabled={!write}>
          {write && <p className="infohint"><Icon name="check" size={14} /> Changes to these details save automatically.</p>}
          <InfoText label="Title" start={p.title} max={200} {...text('title', (t) => t.trim(), (t) => (t.trim() ? null : 'A project needs a title.'))} />
          <InfoText label="Description" kind="area" start={p.summary} max={1000} {...text('summary', (t) => t)} />
          <InfoLine label="Deals" state={info.linkedDealIds}><LinkPicker kinds={DEALS} multi value={deals} onChange={(v) => void saveInfo('linkedDealIds', v.map((d) => d.id))} placeholder="Link deals" icon="dollar" /></InfoLine>
          <InfoText label="Client" start={p.clientName ?? ''} max={200} {...text('clientName', (t) => t.trim() || null)} />
          <InfoLine label="Members" state={info.memberIds}><PeoplePicker value={p.memberIds} users={users} placeholder="Nobody" onChange={(memberIds) => void saveInfo('memberIds', memberIds)} /></InfoLine>
          <div className="row"><InfoText label="Start date" kind="date" start={p.startDate ?? ''} {...date('startDate')} />
            <InfoText label="End date" kind="date" start={p.endDate ?? ''} {...date('endDate')} /></div>
          <InfoText label="Labels (comma separated)" start={p.tags.join(', ')} {...text('tags', list)} />
          <InfoText label="Tech stack (comma separated)" start={p.techStack.join(', ')} {...text('techStack', list)} />
          <InfoText label="Live URL" kind="url" start={p.liveUrl ?? ''} {...text('liveUrl', webAddress, badAddress)} />
          <InfoText label="Repository URL" kind="url" start={p.repoUrl ?? ''} {...text('repoUrl', webAddress, badAddress)} />
          <InfoLine label="Progress is counted from" state={info.progressSource}><select aria-label="Progress is counted from" value={p.progressSource} onChange={(e) => void saveInfo('progressSource', e.target.value)}><option value="tasks">Tasks</option><option value="checklist">Checklist</option></select></InfoLine>
        </fieldset>
        <div>
          <div className="ptabs" role="tablist">{TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}</div>
          {tab === 'tasks' && (p.isArchived ? <p className="muted">Unarchive the project to see its tasks.</p> : <ProjectTasks project={p} phases={phases} projects={projects} onChanged={refresh} />)}
          {tab === 'checklist' && <Checklist p={p} write={write} save={save} />}
          {tab === 'comments' && <Comments p={p} write={write} />}
          {tab === 'links' && <Links p={p} write={write} save={save} />}
          {tab === 'credentials' && <Credentials p={p} save={save} />}
          {tab === 'files' && <Files p={p} write={write} save={save} />}
        </div>
      </div>
    </Modal>
  );
}

type Save = (body: Record<string, unknown> | ((now: Project) => Record<string, unknown>)) => unknown;

function ProjectTasks({ project, phases, projects, onChanged }: { project: Project; phases: Phase[]; projects: Project[]; onChanged: () => void }) {
  const { can } = useMe(); const { users } = useRef_(); const a = useAction();
  const [tasks, setTasks] = useState<Task[]>(); const [subject, setSubject] = useState(''); const [edit, setEdit] = useState<Task | null>(null);
  const load = useCallback(async () => setTasks(await all<Task>('/project-tasks', { projectId: project.id, status: 'all' })), [project.id]);
  useEffect(() => { void load().catch((e) => { setTasks([]); a.setError(e); }); }, [load]);
  const after = async () => { await load(); onChanged(); };
  const add = () => subject.trim() && a.run(async () => { if (!await writeTask('POST', '/project-tasks', { projectId: project.id, phaseId: project.columnId, subject: subject.trim() })) return; setSubject(''); await after(); });
  return <>
    <ErrorBox error={a.error} />
    {!tasks && <Loading small label="Loading tasks…" />}
    {tasks?.length === 0 && !a.error && <p className="muted">No tasks yet.</p>}
    {tasks?.map((t) => <div key={t.id} className="taskline" data-noguard>
      <input type="checkbox" className="round" aria-label={`Done: ${t.subject}`} checked={t.done} disabled={!can('projects:update') || a.busy} onChange={() => a.run(async () => { await writeTask('POST', `/project-tasks/${t.id}/${t.done ? 'undone' : 'done'}`, { version: t.version }); await after(); })} />
      <button className={`linkish plain ${t.done ? 'struck' : ''}`} onClick={() => setEdit(t)}>{t.subject}</button><div style={{ flex: 1 }} />
      {t.dueDate && <span className={taskLate(t) ? 'late' : 'muted'}>{shortDay(t.dueDate)}</span>}<People ids={t.assigneeIds} users={users} />
    </div>)}
    {can('projects:create') && project.completedOn && <p className="muted" style={{ margin: '10px 0 0' }}>This project is completed. Adding a task will reopen it.</p>}
    {can('projects:create') && <div className="addline"><input placeholder="New task" aria-label="New task" value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><Button small busy={a.busy} disabled={!subject.trim()} onClick={add}>Add task</Button></div>}
    {edit && <TaskPanel task={edit} siblings={tasks} projects={projects} phases={phases} onClose={() => setEdit(null)} onChanged={() => void after()} />}
  </>;
}

function Checklist({ p, write, save }: { p: Project; write: boolean; save: Save }) {
  const [text, setText] = useState('');
  const add = () => { if (!text.trim()) return; save((n) => ({ checklist: [...n.checklist, { text: text.trim(), done: false }] })); setText(''); };
  return <>
    {p.checklist.length === 0 && <p className="muted">No checklist items.</p>}
    {p.checklist.map((c) => <div key={c.id} className="taskline" data-noguard>
      <label><input type="checkbox" checked={c.done} disabled={!write} onChange={(e) => { const done = e.target.checked; save((n) => ({ checklist: n.checklist.map((x) => (x.id === c.id ? { ...x, done } : x)) })); }} /> <span className={c.done ? 'struck' : ''}>{c.text}</span></label><div style={{ flex: 1 }} />
      {write && <button className="tbtn" aria-label={`Remove ${c.text}`} onClick={() => save((n) => ({ checklist: n.checklist.filter((x) => x.id !== c.id) }))}><Icon name="x" size={14} /></button>}
    </div>)}
    {write && <div className="addline"><input placeholder="Add item" aria-label="Add checklist item" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><Button small disabled={!text.trim()} onClick={add}>Add</Button></div>}
  </>;
}

function Comments({ p, write }: { p: Project; write: boolean }) {
  const { users } = useRef_(); const a = useAction();
  const [text, setText] = useState('');
  const list = useMore<ProjectComment>((cursor, limit) => get<Page<ProjectComment>>(`/projects/${p.id}/comments`, { sort: 'desc', cursor, limit }), [p.id], 20);
  return <>
    <ErrorBox error={list.error ?? a.error} />
    {!list.ready && !list.error && <Loading small label="Loading comments…" />}
    {list.ready && list.items.length === 0 && <p className="muted">No comments.</p>}
    {list.more && <div className="loadmore"><Button small busy={list.loading} onClick={() => void list.loadMore()}>Load older comments</Button></div>}
    {[...list.items].reverse().map((c) => <div key={c.id} className="card" style={{ marginBottom: 6 }}><div className="muted" style={{ fontSize: 12 }}>{users.find((u) => u.id === c.authorId)?.name ?? 'Deactivated user'} · {dateTime(c.createdAt)}</div>{c.content}</div>)}
    {write && <><textarea value={text} maxLength={5000} onChange={(e) => setText(e.target.value)} placeholder="Add a comment" aria-label="Comment" style={{ width: '100%' }} />
      <div className="actions"><Button small variant="primary" busy={a.busy} disabled={!text.trim()} onClick={() => a.run(async () => { await post(`/projects/${p.id}/comments`, { content: text }); setText(''); await list.reload(); })}>Comment</Button></div></>}
  </>;
}

function Links({ p, write, save }: { p: Project; write: boolean; save: Save }) {
  const [loom, setLoom] = useState({ title: '', url: '' }); const [link, setLink] = useState({ label: '', url: '' });
  return <>
    <h4>Videos</h4>{p.looms.map((l) => <div key={l.id} className="taskline"><a href={l.url} target="_blank" rel="noopener noreferrer">{l.title || l.url}</a><div style={{ flex: 1 }} />{write && <button className="tbtn" aria-label="Remove video" onClick={() => save((n) => ({ looms: n.looms.filter((x) => x.id !== l.id) }))}><Icon name="x" size={14} /></button>}</div>)}
    {write && <div className="addline"><input placeholder="Title" aria-label="Video title" value={loom.title} onChange={(e) => setLoom({ ...loom, title: e.target.value })} /><input placeholder="https://loom.com/share/…" aria-label="Video address" value={loom.url} onChange={(e) => setLoom({ ...loom, url: e.target.value })} /><Button small disabled={!loom.url} onClick={() => { save((n) => ({ looms: [...n.looms, loom] })); setLoom({ title: '', url: '' }); }}>Add</Button></div>}
    <h4>Links</h4>{p.links.map((l) => <div key={l.id} className="taskline"><a href={l.url} target="_blank" rel="noopener noreferrer">{l.label || l.url}</a><div style={{ flex: 1 }} />{write && <button className="tbtn" aria-label="Remove link" onClick={() => save((n) => ({ links: n.links.filter((x) => x.id !== l.id) }))}><Icon name="x" size={14} /></button>}</div>)}
    {write && <div className="addline"><input placeholder="Label" aria-label="Link label" value={link.label} onChange={(e) => setLink({ ...link, label: e.target.value })} /><input placeholder="https://…" aria-label="Link address" value={link.url} onChange={(e) => setLink({ ...link, url: e.target.value })} /><Button small disabled={!link.url} onClick={() => { save((n) => ({ links: [...n.links, link] })); setLink({ label: '', url: '' }); }}>Add</Button></div>}
  </>;
}

const keep = (c: Project['credentials'][number]) => ({ id: c.id, label: c.label, username: c.username, notes: c.notes });
function Credentials({ p, save }: { p: Project; save: Save }) {
  const { can } = useMe(); const a = useAction(); const manage = can('projects:credentials') && !p.isArchived;
  const [revealed, setRevealed] = useState<Record<string, string>>({}); const [showing, setShowing] = useState(''); const [cred, setCred] = useState({ label: '', username: '', secret: '' });
  return <>
    <ErrorBox error={a.error} />
    {p.credentials.length === 0 && <p className="muted">No credentials stored.</p>}
    {p.credentials.map((c) => <div key={c.id} className="card" style={{ marginBottom: 6 }}><strong>{c.label}</strong> {c.username && <span className="muted">{c.username}</span>}
      <div>{revealed[c.id] !== undefined ? <code>{revealed[c.id]}</code> : <span className="muted">••••••••</span>}</div>
      {can('projects:credentials') && <div className="actions" style={{ marginTop: 4 }}>
        <IconAction icon="eye" label="Show it for 30 seconds (this is logged)" busy={a.busy && showing === c.id} disabled={a.busy} onClick={() => { setShowing(c.id); void a.run(async () => { const r = await post<{ secret: string }>(`/projects/${p.id}/credentials/${c.id}/reveal`); setRevealed((x) => ({ ...x, [c.id]: r.secret })); setTimeout(() => setRevealed((x) => { const { [c.id]: _gone, ...rest } = x; void _gone; return rest; }), 30_000); }); }} />
        {manage && <IconAction danger icon="trash" label={`Remove ${c.label}`} onClick={async () => { if (await ask(`Remove "${c.label}"?`)) save((n) => ({ credentials: n.credentials.filter((x) => x.id !== c.id).map(keep) })); }} />}</div>}</div>)}
    {manage && <><div className="addline"><input placeholder="Label" aria-label="Credential label" value={cred.label} onChange={(e) => setCred({ ...cred, label: e.target.value })} /><input placeholder="Username" aria-label="Username" value={cred.username} onChange={(e) => setCred({ ...cred, username: e.target.value })} /></div>
      <div className="addline"><input type="password" placeholder="Password or key" aria-label="Password or key" autoComplete="new-password" value={cred.secret} onChange={(e) => setCred({ ...cred, secret: e.target.value })} /><Button small disabled={!cred.label.trim() || !cred.secret} onClick={() => { save((n) => ({ credentials: [...n.credentials.map(keep), { label: cred.label.trim(), username: cred.username || null, notes: null, secret: cred.secret }] })); setCred({ label: '', username: '', secret: '' }); }}>Store</Button></div>
      <p className="muted" style={{ fontSize: 12 }}>Secrets are encrypted and never shown in lists. Every reveal is recorded.</p></>}
  </>;
}

function Files({ p, write, save }: { p: Project; write: boolean; save: Save }) {
  const { can } = useMe(); const a = useAction(); const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Record<string, { name: string; url?: string }>>({});
  const key = p.attachmentFileIds.join(',');
  useEffect(() => {
    let live = true;
    void Promise.all(key.split(',').filter(Boolean).map(async (id) => [id, await get<{ url: string; name: string }>(`/files/${id}/download-url`).catch(() => ({ name: 'Unavailable file', url: undefined }))] as const))
      .then((x) => { if (live) setFiles(Object.fromEntries(x)); });
    return () => { live = false; };
  }, [key]);
  return <>
    <ErrorBox error={a.error} />
    {p.attachmentFileIds.length === 0 && <p className="muted">No files attached.</p>}
    {p.attachmentFileIds.map((id) => <div key={id} className="taskline">{files[id]?.url ? <a href={files[id]!.url} target="_blank" rel="noopener noreferrer">{files[id]!.name}</a> : files[id] ? <span>{files[id]!.name}</span> : <span className="skel inline" />}<div style={{ flex: 1 }} />
      {write && <button className="tbtn" aria-label="Detach file" title="Detach" onClick={() => save((n) => ({ attachmentFileIds: n.attachmentFileIds.filter((x) => x !== id) }))}><Icon name="x" size={14} /></button>}</div>)}
    {write && can('files:create') && <><input ref={input} type="file" data-noguard hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) void a.run(async () => { const rec = await uploadFile(file, undefined, { projectId: p.id }); save((n) => ({ attachmentFileIds: [...n.attachmentFileIds, rec.id] })); }); e.target.value = ''; }} />
      <Button small busy={a.busy} onClick={() => input.current?.click()}>Attach file</Button></>}
  </>;
}
