'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { del, get, patch, post, uploadFile, type Page } from '@/lib/api/client';
import { Button, ErrorBox, Field, Modal, dateTime, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import type { PortfolioProject, ProjectComment } from '@shared/types/project-board';
import type { FileRecord } from '@shared/types/file';

type PublicProject = Omit<PortfolioProject, 'credentials'> & { credentials: { id: string; label: string; username: string | null; notes: string | null }[] };
interface BoardCol { id: string; name: string; color: string; rank: string; cards: PublicProject[] }

function CardView({ p, onOpen }: { p: PublicProject; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: p.id });
  const done = p.checklist.filter((c) => c.done).length;
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} className="kcard" style={{ opacity: isDragging ? 0.4 : 1 }} onClick={() => !isDragging && onOpen()}>
      <div className="t">{p.title}</div>{p.clientName && <div className="muted" style={{ fontSize: 12 }}>{p.clientName}</div>}
      <div className="m"><span>{p.looms.length ? `🎥 ${p.looms.length} ` : ''}{p.links.length ? `🔗 ${p.links.length} ` : ''}{p.credentials.length ? `🔑 ${p.credentials.length}` : ''}</span><span>{p.checklist.length ? `☑ ${done}/${p.checklist.length}` : ''}</span></div>
      {p.tags.length > 0 && <div className="chips" style={{ marginTop: 4 }}>{p.tags.slice(0, 4).map((t) => <span key={t} className="chip">{t}</span>)}</div>}
    </div>
  );
}
function ColView({ col, onOpen, children }: { col: BoardCol; onOpen: (p: PublicProject) => void; children?: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  return <div className="col" ref={setNodeRef} style={isOver ? { outline: '2px solid #93c5fd' } : undefined}><h3><span style={{ borderLeft: `4px solid ${col.color}`, paddingLeft: 6 }}>{col.name}</span><small>{col.cards.length}</small></h3>
    {col.cards.map((c) => <CardView key={c.id} p={c} onOpen={() => onOpen(c)} />)}{children}</div>;
}

export default function Projects() {
  const { can } = useMe();
  const [cols, setCols] = useState<BoardCol[]>([]); const [error, setError] = useState<unknown>(); const [open, setOpen] = useState<PublicProject | null>(null); const [q, setQ] = useState(''); const [newCard, setNewCard] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const load = useCallback(async () => { try { setCols((await get<{ columns: BoardCol[] }>('/project-board')).columns); setError(undefined); } catch (e) { setError(e); } }, []);
  useEffect(() => { void load(); }, [load]);
  const find = (id: string) => cols.flatMap((c) => c.cards).find((c) => c.id === id);
  const onDragEnd = async (e: DragEndEvent) => {
    const card = find(String(e.active.id)); const over = e.over ? String(e.over.id) : null; if (!card || !over) return;
    const targetCol = cols.find((c) => c.id === over) ?? cols.find((c) => c.cards.some((x) => x.id === over)); if (!targetCol) return;
    if (targetCol.id === card.columnId) return;
    const before = cols;
    setCols(cols.map((c) => ({ ...c, cards: c.id === card.columnId ? c.cards.filter((x) => x.id !== card.id) : c.id === targetCol.id ? [...c.cards, { ...card, columnId: targetCol.id }] : c.cards })));
    try { await post(`/projects/${card.id}/move`, { columnId: targetCol.id, version: card.version }); await load(); } catch (err) { setCols(before); setError(err); }
  };
  const match = (p: PublicProject) => !q || [p.title, p.clientName ?? '', ...p.tags, ...p.techStack].join(' ').toLowerCase().includes(q.toLowerCase());
  return (
    <>
      <div className="bar"><h1>Projects</h1><input placeholder="Filter cards, tags, tech" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter cards" /><div className="grow" />
        {can('projects:write') && <Button variant="primary" onClick={async () => { const name = prompt('Industry (column name)'); if (name?.trim()) { await post('/project-columns', { name: name.trim() }); await load(); } }}>+ Industry column</Button>}</div>
      <ErrorBox error={error} />
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="board">{cols.map((c) => <ColView key={c.id} col={{ ...c, cards: c.cards.filter(match) }} onOpen={setOpen}>
          {can('projects:write') && <Button small onClick={() => setNewCard(c.id)}>+ Project</Button>}
          {can('projects:delete') && c.cards.length === 0 && <Button small variant="danger" onClick={async () => { await del(`/project-columns/${c.id}`); await load(); }}>Delete column</Button>}</ColView>)}</div>
        <DragOverlay />
      </DndContext>
      {cols.length === 0 && <div className="empty">No industries yet. Add a column, then add a card per delivered project.</div>}
      {newCard && <NewCard columnId={newCard} onClose={() => setNewCard(null)} onSaved={() => { setNewCard(null); void load(); }} />}
      {open && <Detail project={open} onClose={() => setOpen(null)} onChanged={() => { void load(); }} />}
    </>
  );
}

function NewCard({ columnId, onClose, onSaved }: { columnId: string; onClose: () => void; onSaved: () => void }) {
  const a = useAction(); const [f, setF] = useState({ title: '', clientName: '', summary: '' });
  return <Modal title="New project card" onClose={onClose}><ErrorBox error={a.error} /><Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
    <Field label="Client"><input value={f.clientName} onChange={(e) => setF({ ...f, clientName: e.target.value })} /></Field><Field label="Summary"><textarea value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></Field>
    <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.title.trim()} onClick={() => a.run(async () => { await post('/projects', { columnId, title: f.title, clientName: f.clientName || null, summary: f.summary }); onSaved(); })}>Create</Button></div></Modal>;
}

                                                                                                         
function Detail({ project, onClose, onChanged }: { project: PublicProject; onClose: () => void; onChanged: () => void }) {
  const { can } = useMe(); const { users } = useRef_(); const a = useAction();
  const [p, setP] = useState(project); const [comments, setComments] = useState<ProjectComment[]>([]); const [files, setFiles] = useState<FileRecord[]>([]); const [text, setText] = useState('');
  const [revealed, setRevealed] = useState<Record<string, string>>({}); const input = useRef<HTMLInputElement>(null);
  const loadExtra = useCallback(async () => { setComments((await get<Page<ProjectComment>>(`/projects/${p.id}/comments`)).items); }, [p.id]);
  useEffect(() => { void loadExtra().catch(() => undefined); }, [loadExtra]);
  const save = (body: Record<string, unknown>) => a.run(async () => { const next = await patch<PublicProject>(`/projects/${p.id}`, { ...body, version: p.version }); setP(next); onChanged(); });
  const [loom, setLoom] = useState({ title: '', url: '' }); const [link, setLink] = useState({ label: '', url: '' }); const [check, setCheck] = useState(''); const [cred, setCred] = useState({ label: '', username: '', secret: '' });
  return (
    <Modal title={p.title} onClose={onClose} wide>
      <ErrorBox error={a.error} />
      <div className="grid2">
        <div>
          <Field label="Summary"><textarea defaultValue={p.summary} onBlur={(e) => e.target.value !== p.summary && save({ summary: e.target.value })} /></Field>
          <div className="row"><Field label="Client"><input defaultValue={p.clientName ?? ''} onBlur={(e) => save({ clientName: e.target.value || null })} /></Field><Field label="Live URL"><input defaultValue={p.liveUrl ?? ''} onBlur={(e) => save({ liveUrl: e.target.value || null })} /></Field></div>
          <div className="row"><Field label="Tech stack (comma separated)"><input defaultValue={p.techStack.join(', ')} onBlur={(e) => save({ techStack: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></Field><Field label="Tags"><input defaultValue={p.tags.join(', ')} onBlur={(e) => save({ tags: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></Field></div>
          <h4>Looms</h4>{p.looms.map((l) => <div key={l.id}><a href={l.url} target="_blank" rel="noopener noreferrer">🎥 {l.title || l.url}</a> <Button small onClick={() => save({ looms: p.looms.filter((x) => x.id !== l.id) })}>✕</Button></div>)}
          <div className="row"><input placeholder="Title" value={loom.title} onChange={(e) => setLoom({ ...loom, title: e.target.value })} /><input placeholder="https://loom.com/share/…" value={loom.url} onChange={(e) => setLoom({ ...loom, url: e.target.value })} /><Button small disabled={!loom.url} onClick={() => { void save({ looms: [...p.looms, loom] }); setLoom({ title: '', url: '' }); }}>Add</Button></div>
          <h4>Links</h4>{p.links.map((l) => <div key={l.id}><a href={l.url} target="_blank" rel="noopener noreferrer">🔗 {l.label || l.url}</a> <Button small onClick={() => save({ links: p.links.filter((x) => x.id !== l.id) })}>✕</Button></div>)}
          <div className="row"><input placeholder="Label" value={link.label} onChange={(e) => setLink({ ...link, label: e.target.value })} /><input placeholder="https://…" value={link.url} onChange={(e) => setLink({ ...link, url: e.target.value })} /><Button small disabled={!link.url} onClick={() => { void save({ links: [...p.links, link] }); setLink({ label: '', url: '' }); }}>Add</Button></div>
          <h4>Checklist</h4>{p.checklist.map((c) => <div key={c.id}><label><input type="checkbox" checked={c.done} onChange={(e) => save({ checklist: p.checklist.map((x) => (x.id === c.id ? { ...x, done: e.target.checked } : x)) })} /> {c.text}</label></div>)}
          <div className="row"><input placeholder="Add item" value={check} onChange={(e) => setCheck(e.target.value)} /><Button small disabled={!check} onClick={() => { void save({ checklist: [...p.checklist, { text: check, done: false }] }); setCheck(''); }}>Add</Button></div>
        </div>
        <div>
          <h4 style={{ marginTop: 0 }}>Credentials</h4>
          {p.credentials.map((c) => <div key={c.id} className="card" style={{ marginBottom: 6 }}><strong>{c.label}</strong> {c.username && <span className="muted">{c.username}</span>}
            <div>{revealed[c.id] !== undefined ? <code>{revealed[c.id]}</code> : <span className="muted">••••••••</span>}</div>
            <div className="actions" style={{ marginTop: 4 }}>{can('projects:credentials') && <Button small onClick={() => a.run(async () => { const r = await post<{ secret: string }>(`/projects/${p.id}/credentials/${c.id}/reveal`); setRevealed({ ...revealed, [c.id]: r.secret }); setTimeout(() => setRevealed((x) => { const { [c.id]: _gone, ...rest } = x; void _gone; return rest; }), 30_000); })}>Reveal (logged)</Button>}
              {can('projects:credentials') && <Button small variant="danger" onClick={() => save({ credentials: p.credentials.filter((x) => x.id !== c.id).map((x) => ({ id: x.id, label: x.label, username: x.username, notes: x.notes })) })}>Remove</Button>}</div></div>)}
          {can('projects:credentials') && <><div className="row"><input placeholder="Label" value={cred.label} onChange={(e) => setCred({ ...cred, label: e.target.value })} /><input placeholder="Username" value={cred.username} onChange={(e) => setCred({ ...cred, username: e.target.value })} /></div>
            <div className="row"><input type="password" placeholder="Password or key" autoComplete="new-password" value={cred.secret} onChange={(e) => setCred({ ...cred, secret: e.target.value })} /><Button small disabled={!cred.label || !cred.secret} onClick={() => { void save({ credentials: [...p.credentials.map((x) => ({ id: x.id, label: x.label, username: x.username, notes: x.notes })), { label: cred.label, username: cred.username || null, notes: null, secret: cred.secret }] }); setCred({ label: '', username: '', secret: '' }); }}>Store</Button></div>
            <p className="muted" style={{ fontSize: 12 }}>Secrets are encrypted and never shown in lists. Every reveal is recorded.</p></>}
          <h4>Files</h4>{files.map((f) => <div key={f.id}>{f.name}</div>)}
          {can('projects:write') && <><input ref={input} type="file" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) void a.run(async () => { const rec = await uploadFile(file, undefined, { projectId: p.id }); setFiles((x) => [...x, rec as unknown as FileRecord]); await patch(`/projects/${p.id}`, { attachmentFileIds: [...p.attachmentFileIds, rec.id], version: p.version }).then((n) => setP(n as PublicProject)); }); e.target.value = ''; }} /><Button small onClick={() => input.current?.click()}>Attach file</Button></>}
          <h4>Comments</h4>{comments.map((c) => <div key={c.id} className="card" style={{ marginBottom: 6 }}><div className="muted" style={{ fontSize: 12 }}>{users.find((u) => u.id === c.authorId)?.name} · {dateTime(c.createdAt)}</div>{c.content}</div>)}
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a comment" aria-label="Comment" /><div className="actions"><Button small variant="primary" disabled={!text.trim()} onClick={() => a.run(async () => { await post(`/projects/${p.id}/comments`, { content: text }); setText(''); await loadExtra(); })}>Comment</Button></div>
        </div>
      </div>
      <div className="actions">{can('projects:delete') && <Button variant="danger" onClick={() => a.run(async () => { if (confirm('Delete this card?')) { await del(`/projects/${p.id}`); onChanged(); onClose(); } })}>Delete card</Button>}<Button onClick={onClose}>Close</Button></div>
    </Modal>
  );
}
