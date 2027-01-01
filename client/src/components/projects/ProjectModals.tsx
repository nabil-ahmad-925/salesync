'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, patch, post, uploadFile, type Page } from '@/lib/api/client';
import { Button, ErrorBox, Field, Modal, dateTime, useAction } from '@/components/ui';
import { LinkPicker, type Ref } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import type { ProjectComment } from '@shared/types/project-board';
import { People, PeoplePicker, all, shortDay, taskLate, today, useDealNames, type Phase, type Project, type Task } from './kit';
import { TaskPanel } from './TaskPanel';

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

export function ProjectDetail({ project, phases, projects, onClose, onChanged }: { project: Project; phases: Phase[]; projects: Project[]; onClose: () => void; onChanged: () => void }) {
  const { can } = useMe(); const { users } = useRef_(); const a = useAction();
  const [p, setP] = useState(project); const [tab, setTab] = useState<TabId>('tasks');
  const latest = useRef(project); const queue = useRef<Promise<unknown>>(Promise.resolve());
  const take = (n: Project) => { latest.current = n; setP(n); onChanged(); };
  // One save at a time, each with the version the one before it returned.
  const save = (body: Record<string, unknown> | ((now: Project) => Record<string, unknown>)) => a.run(() => {
    const next = queue.current.then(async () => take(await patch<Project>(`/projects/${p.id}`, { ...(typeof body === 'function' ? body(latest.current) : body), version: latest.current.version })));
    queue.current = next.catch(() => undefined);
    return next;
  });
  const act = (path: string, body: Record<string, unknown>) => a.run(async () => { await queue.current; take(await post<Project>(`/projects/${p.id}/${path}`, { ...body, version: latest.current.version })); });
  const refresh = () => a.run(async () => take(await get<Project>(`/projects/${p.id}`)));
  const write = can('projects:update') && !p.isArchived;
  const dealNames = useDealNames(p.linkedDealIds);
  const deals: Ref[] = p.linkedDealIds.map((id) => ({ kind: 'deals', id, name: dealNames[id] ?? '' }));
  return (
    <Modal title={p.title} onClose={onClose} wide>
      <ErrorBox error={a.error} />
      <div className="bar">
        <select aria-label="Phase" value={p.columnId} disabled={!write} onChange={(e) => act('move', { columnId: e.target.value })}>{phases.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        {p.completedOn ? <span className="dflag done"><Icon name="check" size={14} /> Completed {shortDay(p.completedOn)}</span> : null}
        {p.isArchived && <span className="chip">Archived</span>}
        <div className="grow" />
        {write && <Button small onClick={() => save({ completedOn: p.completedOn ? null : today() })}>{p.completedOn ? 'Reopen' : 'Mark as completed'}</Button>}
        {can('projects:update') && !p.isArchived && <Button small onClick={() => act('archive', {})}>Archive</Button>}
        {can('projects:update') && p.isArchived && <Button small onClick={() => act('unarchive', {})}>Unarchive</Button>}
        {can('projects:delete') && <Button small variant="danger" onClick={() => a.run(async () => { if (confirm(`Delete "${p.title}" and its tasks?`)) { await del(`/projects/${p.id}`); onChanged(); onClose(); } })}>Delete</Button>}
      </div>
      <div className="pdetail">
        <fieldset className="bare" disabled={!write}>
          <Field label="Title"><input defaultValue={p.title} maxLength={200} onBlur={(e) => e.target.value.trim() && e.target.value !== latest.current.title && save({ title: e.target.value.trim() })} /></Field>
          <Field label="Description"><textarea defaultValue={p.summary} maxLength={1000} onBlur={(e) => e.target.value !== latest.current.summary && save({ summary: e.target.value })} /></Field>
          <div className="field"><label>Deals</label><LinkPicker kinds={DEALS} multi value={deals} onChange={(v) => save({ linkedDealIds: v.map((d) => d.id) })} placeholder="Link deals" icon="dollar" /></div>
          <Field label="Client"><input defaultValue={p.clientName ?? ''} maxLength={200} onBlur={(e) => e.target.value !== (latest.current.clientName ?? '') && save({ clientName: e.target.value || null })} /></Field>
          <div className="field"><label>Members</label><PeoplePicker value={p.memberIds} users={users} placeholder="Nobody" onChange={(memberIds) => save({ memberIds })} /></div>
          <div className="row"><Field label="Start date"><input type="date" value={p.startDate ?? ''} onChange={(e) => save({ startDate: e.target.value || null })} /></Field><Field label="End date"><input type="date" value={p.endDate ?? ''} onChange={(e) => save({ endDate: e.target.value || null })} /></Field></div>
          <Field label="Labels (comma separated)"><input defaultValue={p.tags.join(', ')} onBlur={(e) => e.target.value !== latest.current.tags.join(', ') && save({ tags: list(e.target.value) })} /></Field>
          <Field label="Tech stack (comma separated)"><input defaultValue={p.techStack.join(', ')} onBlur={(e) => e.target.value !== latest.current.techStack.join(', ') && save({ techStack: list(e.target.value) })} /></Field>
          <Field label="Live URL"><input defaultValue={p.liveUrl ?? ''} onBlur={(e) => e.target.value !== (latest.current.liveUrl ?? '') && save({ liveUrl: e.target.value || null })} /></Field>
          <Field label="Repository URL"><input defaultValue={p.repoUrl ?? ''} onBlur={(e) => e.target.value !== (latest.current.repoUrl ?? '') && save({ repoUrl: e.target.value || null })} /></Field>
          <Field label="Progress is counted from"><select value={p.progressSource} onChange={(e) => save({ progressSource: e.target.value })}><option value="tasks">Tasks</option><option value="checklist">Checklist</option></select></Field>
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
  useEffect(() => { void load().catch(() => setTasks([])); }, [load]);
  const after = async () => { await load(); onChanged(); };
  const add = () => subject.trim() && a.run(async () => { await post('/project-tasks', { projectId: project.id, phaseId: project.columnId, subject: subject.trim() }); setSubject(''); await after(); });
  return <>
    <ErrorBox error={a.error} />
    {!tasks && <p className="muted">Loading…</p>}
    {tasks?.length === 0 && <p className="muted">No tasks yet.</p>}
    {tasks?.map((t) => <div key={t.id} className="taskline">
      <input type="checkbox" className="round" aria-label={`Done: ${t.subject}`} checked={t.done} disabled={!can('projects:update')} onChange={() => a.run(async () => { await post(`/project-tasks/${t.id}/${t.done ? 'undone' : 'done'}`, { version: t.version }); await after(); })} />
      <button className={`linkish plain ${t.done ? 'struck' : ''}`} onClick={() => setEdit(t)}>{t.subject}</button><div style={{ flex: 1 }} />
      {t.dueDate && <span className={taskLate(t) ? 'late' : 'muted'}>{shortDay(t.dueDate)}</span>}<People ids={t.assigneeIds} users={users} />
    </div>)}
    {can('projects:create') && <div className="addline"><input placeholder="New task" aria-label="New task" value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><Button small busy={a.busy} disabled={!subject.trim()} onClick={add}>Add task</Button></div>}
    {edit && <TaskPanel task={edit} siblings={tasks} projects={projects} phases={phases} onClose={() => setEdit(null)} onChanged={() => void after()} />}
  </>;
}

function Checklist({ p, write, save }: { p: Project; write: boolean; save: Save }) {
  const [text, setText] = useState('');
  const add = () => { if (!text.trim()) return; save((n) => ({ checklist: [...n.checklist, { text: text.trim(), done: false }] })); setText(''); };
  return <>
    {p.checklist.length === 0 && <p className="muted">No checklist items.</p>}
    {p.checklist.map((c) => <div key={c.id} className="taskline">
      <label><input type="checkbox" checked={c.done} disabled={!write} onChange={(e) => { const done = e.target.checked; save((n) => ({ checklist: n.checklist.map((x) => (x.id === c.id ? { ...x, done } : x)) })); }} /> <span className={c.done ? 'struck' : ''}>{c.text}</span></label><div style={{ flex: 1 }} />
      {write && <button className="tbtn" aria-label={`Remove ${c.text}`} onClick={() => save((n) => ({ checklist: n.checklist.filter((x) => x.id !== c.id) }))}><Icon name="x" size={14} /></button>}
    </div>)}
    {write && <div className="addline"><input placeholder="Add item" aria-label="Add checklist item" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><Button small disabled={!text.trim()} onClick={add}>Add</Button></div>}
  </>;
}

function Comments({ p, write }: { p: Project; write: boolean }) {
  const { users } = useRef_(); const a = useAction();
  const [comments, setComments] = useState<ProjectComment[]>([]); const [text, setText] = useState('');
  const load = useCallback(async () => setComments((await get<Page<ProjectComment>>(`/projects/${p.id}/comments`, { limit: 100 })).items), [p.id]);
  useEffect(() => { void load().catch(() => undefined); }, [load]);
  return <>
    <ErrorBox error={a.error} />
    {comments.length === 0 && <p className="muted">No comments.</p>}
    {comments.map((c) => <div key={c.id} className="card" style={{ marginBottom: 6 }}><div className="muted" style={{ fontSize: 12 }}>{users.find((u) => u.id === c.authorId)?.name ?? 'Deactivated user'} · {dateTime(c.createdAt)}</div>{c.content}</div>)}
    {write && <><textarea value={text} maxLength={5000} onChange={(e) => setText(e.target.value)} placeholder="Add a comment" aria-label="Comment" style={{ width: '100%' }} />
      <div className="actions"><Button small variant="primary" busy={a.busy} disabled={!text.trim()} onClick={() => a.run(async () => { await post(`/projects/${p.id}/comments`, { content: text }); setText(''); await load(); })}>Comment</Button></div></>}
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
  const [revealed, setRevealed] = useState<Record<string, string>>({}); const [cred, setCred] = useState({ label: '', username: '', secret: '' });
  return <>
    <ErrorBox error={a.error} />
    {p.credentials.length === 0 && <p className="muted">No credentials stored.</p>}
    {p.credentials.map((c) => <div key={c.id} className="card" style={{ marginBottom: 6 }}><strong>{c.label}</strong> {c.username && <span className="muted">{c.username}</span>}
      <div>{revealed[c.id] !== undefined ? <code>{revealed[c.id]}</code> : <span className="muted">••••••••</span>}</div>
      {can('projects:credentials') && <div className="actions" style={{ marginTop: 4 }}>
        <Button small onClick={() => a.run(async () => { const r = await post<{ secret: string }>(`/projects/${p.id}/credentials/${c.id}/reveal`); setRevealed((x) => ({ ...x, [c.id]: r.secret })); setTimeout(() => setRevealed((x) => { const { [c.id]: _gone, ...rest } = x; void _gone; return rest; }), 30_000); })}>Reveal (logged)</Button>
        {manage && <Button small variant="danger" onClick={() => confirm(`Remove "${c.label}"?`) && save((n) => ({ credentials: n.credentials.filter((x) => x.id !== c.id).map(keep) }))}>Remove</Button>}</div>}</div>)}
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
    {p.attachmentFileIds.map((id) => <div key={id} className="taskline">{files[id]?.url ? <a href={files[id]!.url} target="_blank" rel="noopener noreferrer">{files[id]!.name}</a> : <span>{files[id]?.name ?? 'Loading…'}</span>}<div style={{ flex: 1 }} />
      {write && <button className="tbtn" aria-label="Detach file" title="Detach" onClick={() => save((n) => ({ attachmentFileIds: n.attachmentFileIds.filter((x) => x !== id) }))}><Icon name="x" size={14} /></button>}</div>)}
    {write && can('files:create') && <><input ref={input} type="file" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) void a.run(async () => { const rec = await uploadFile(file, undefined, { projectId: p.id }); save((n) => ({ attachmentFileIds: [...n.attachmentFileIds, rec.id] })); }); e.target.value = ''; }} />
      <Button small busy={a.busy} onClick={() => input.current?.click()}>Attach file</Button></>}
  </>;
}
