'use client';
import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { get, post, patch, del, uploadFile, type Page } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { Button, ErrorBox, dateTime, useAction } from './ui';
import { useMe } from './AppShell';
import { useRef_ } from './Ref';
import { Icon, type IconName } from './icons';
import { ActivityModal } from './ActivityModal';
import type { Note, NoteComment } from '@shared/types/note';
import type { FileRecord, ALLOWED_MIME as ServerMime } from '@shared/types/file';
import type { Activity } from '@shared/types/activity';
import type { CrmEvent } from '@shared/types/event';
import type { EmailThread } from '@shared/types/email';

export type RecordKind = 'contact' | 'organization' | 'lead' | 'deal';
const PARAM: Record<RecordKind, string> = { contact: 'contactId', organization: 'organizationId', lead: 'leadId', deal: 'dealId' };
const LINKS: Record<RecordKind, 'contactIds' | 'organizationIds' | 'leadIds' | 'dealIds'> = { contact: 'contactIds', organization: 'organizationIds', lead: 'leadIds', deal: 'dealIds' };
const links = (kind: RecordKind, id: string) => ({ contactIds: [] as string[], organizationIds: [] as string[], leadIds: [] as string[], dealIds: [] as string[], [LINKS[kind]]: [id] });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const TYPES = ['call', 'meeting', 'task', 'deadline', 'email'] as const;
const TYPE_ICON: Record<string, IconName> = { call: 'phone', meeting: 'meeting', task: 'clock', deadline: 'flag', email: 'mail', lunch: 'lunch' };

const DESCRIBE: Record<string, (e: CrmEvent) => string> = {
  created: (e) => `Created${e.meta.name ? ` “${e.meta.name}”` : ''}`, updated: (e) => (e.changes.length ? `Changed ${e.changes.map((c) => c.field).join(', ')}` : 'Updated'),
  stage_changed: () => 'Moved to another stage', status_changed: (e) => `Status changed${e.changes[0] ? ` (${String(e.changes[0].from)} → ${String(e.changes[0].to)})` : ''}`,
  outreach_sent: () => 'Outreach sent', reply_received: () => 'Reply received', deal_created: () => 'Deal created', lead_created: () => 'Lead created', lead_converted: () => 'Lead converted to a deal',
  deal_won: () => 'Deal won', deal_lost: () => 'Deal lost', note_added: () => 'Note added', email_sent: (e) => `Email sent: ${e.meta.subject ?? ''}`, email_received: (e) => `Email received: ${e.meta.subject ?? ''}`, deleted: () => 'Deleted',
};

type Composer = 'activity' | 'notes' | 'call' | 'email' | 'files';
type Filter = 'all' | 'activities' | 'notes' | 'emails' | 'files' | 'leads' | 'deals' | 'changelog';
/** A lead or deal belonging to this record, listed in its history. */
export interface LinkedRecord { kind: 'leads' | 'deals'; id: string; title: string; at: string }
interface Entry { key: string; at: string; kind: Exclude<Filter, 'all'>; node: ReactNode; icon: IconName; note?: boolean }

   
                                                                                                       
                                                                          
   
const PARAM_AREA = { contact: 'contacts', organization: 'organizations', lead: 'leads', deal: 'deals' } as const;

export function RecordTabs({ kind, id, contactId, organizationId, dealId, leadId, onChanged, compact, notesFirst, quickSchedule, linked, related }: { kind: RecordKind; id: string; contactId?: string | null; organizationId?: string | null; dealId?: string | null; leadId?: string | null; onChanged?: () => void; compact?: boolean; notesFirst?: boolean; quickSchedule?: boolean; linked?: LinkedRecord[]; related?: { contact?: string; organization?: string } }) {
  const { can, me } = useMe(); const { users } = useRef_();
  const q = { [PARAM[kind]]: id };
  const notes = useFetch(() => (can('notes:read') ? get<Page<Note>>('/notes', q) : Promise.resolve({ items: [] as Note[] })), [kind, id]);
  const acts = useFetch(() => (can('activities:read') ? get<Page<Activity>>('/activities', q) : Promise.resolve({ items: [] as Activity[] })), [kind, id]);
  const files = useFetch(() => (can('files:read') ? get<Page<FileRecord>>('/files', q) : Promise.resolve({ items: [] as FileRecord[] })), [kind, id]);
  const mails = useFetch(() => (can('inbox:own') ? get<Page<EmailThread>>('/inbox/threads', q) : Promise.resolve({ items: [] as EmailThread[] })), [kind, id]);
  const events = useFetch(() => (can(`${PARAM_AREA[kind]}:read`) ? get<{ items: CrmEvent[] }>('/history', { entityType: kind, entityId: id }) : Promise.resolve({ items: [] as CrmEvent[] })), [kind, id]);
  const [chosen, setComposer] = useState<Composer>(notesFirst ? 'notes' : 'activity'); const [expand, setExpand] = useState(false); const [filter, setFilter] = useState<Filter>('all'); const [openComposer, setOpenComposer] = useState(false);
  const a = useAction(); const [editAct, setEditAct] = useState<Activity | null>(null);
  const [text, setText] = useState(''); const [f, setF] = useState({ type: 'call' as (typeof TYPES)[number], subject: '', dueDate: new Date().toISOString().slice(0, 10), dueTime: '' });
  const who = (uid: string) => users.find((u) => u.id === uid)?.name ?? 'Someone';
  const refresh = async () => { await Promise.all([notes.reload(), acts.reload(), files.reload(), events.reload()]); onChanged?.(); };
  const toggleDone = async (x: Activity) => { await post(`/activities/${x.id}/done`, { done: !x.done }); await refresh(); };
  const download = async (x: FileRecord) => { const { url } = await get<{ url: string }>(`/files/${x.id}/download-url`); window.open(url, '_blank', 'noopener'); };

  const openActs = (acts.data?.items ?? []).filter((x) => !x.done).sort((p, q2) => `${p.dueDate} ${p.dueTime ?? ''}`.localeCompare(`${q2.dueDate} ${q2.dueTime ?? ''}`));
  const pinned = (notes.data?.items ?? []).filter((n) => n.pinned);
  const today = new Date().toISOString().slice(0, 10);

  const noteCard = (n: Note) => <NoteItem n={n} expand={expand} who={who} onChanged={refresh} />;
  const actCard = (x: Activity) => (
    <div className="item" style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
      <button className={`done-dot ${x.done ? 'on' : ''}`} disabled={!can('activities:update')} aria-label={`Mark ${x.subject} ${x.done ? 'not done' : 'done'}`} onClick={() => toggleDone(x)}>{x.done && <Icon name="check" size={13} />}</button>
      <div><button className="linkish" title="Open activity" onClick={() => setEditAct(x)} style={{ fontWeight: 600, textAlign: 'left', textDecoration: x.done ? 'line-through' : undefined, color: !x.done && x.dueDate < today ? 'var(--bad)' : 'var(--text)' }}>{x.subject}</button>
        <div className="meta">{x.type} · {x.dueDate}{x.dueTime ? ` ${x.dueTime}` : ''} · {who(x.ownerId)}{related?.contact && x.contactId === contactId && <> · <Icon name="contact" size={12} /> {related.contact}</>}{related?.organization && x.organizationId === organizationId && <> · <Icon name="org" size={12} /> {related.organization}</>}</div></div></div>
  );

  const entries: Entry[] = useMemo(() => {
    const e: Entry[] = [];
    for (const x of acts.data?.items ?? []) e.push({ key: `a${x.id}`, at: x.doneAt ?? x.createdAt, kind: 'activities', icon: TYPE_ICON[x.type] ?? 'clock', node: actCard(x) });
    for (const n of notes.data?.items ?? []) e.push({ key: `n${n.id}`, at: n.createdAt, kind: 'notes', icon: 'note', note: true, node: noteCard(n) });
    for (const t of mails.data?.items ?? []) e.push({ key: `m${t.id}`, at: t.lastMessageAt, kind: 'emails', icon: 'mail', node: <div className="item"><b>{t.subject}</b><div className="muted">{t.snippet}</div><div className="meta">{t.messageCount} message(s) · {dateTime(t.lastMessageAt)}</div></div> });
    for (const x of files.data?.items ?? []) e.push({ key: `f${x.id}`, at: x.createdAt, kind: 'files', icon: 'file', node: <div className="item"><a href="#" onClick={(ev) => { ev.preventDefault(); void download(x); }}>{x.name}</a> <span className="muted">{(x.sizeBytes / 1024).toFixed(0)} KB</span>
      {can('files:delete') && <> · <a href="#" style={{ color: 'var(--bad)' }} onClick={async (ev) => { ev.preventDefault(); await del(`/files/${x.id}`); await refresh(); }}>Delete</a></>}<div className="meta">{dateTime(x.createdAt)}</div></div> });
    for (const v of events.data?.items ?? []) e.push({ key: `e${v.id}`, at: v.at, kind: 'changelog', icon: 'clock', node: <div className="item"><span>{(DESCRIBE[v.type] ?? (() => v.type))(v)}</span><div className="meta">{who(v.actorId)} · {dateTime(v.at)}</div></div> });
    for (const x of linked ?? []) e.push({ key: `l${x.id}`, at: x.at, kind: x.kind, icon: x.kind === 'deals' ? 'deals' : 'leads', node: <div className="item"><a href={`/${x.kind}/${x.id}/`}><b>{x.title}</b></a><div className="meta">{x.kind === 'deals' ? 'Deal' : 'Lead'} created · {dateTime(x.at)}</div></div> });
    return e.sort((p, q2) => q2.at.localeCompare(p.at));
  }, [acts.data, notes.data, mails.data, files.data, events.data, users, expand, linked]);                                                   
  const count = (k: Filter) => (k === 'all' ? entries.length : entries.filter((x) => x.kind === k).length);
  const shown = entries.filter((x) => filter === 'all' || x.kind === filter);
  const tabIcon: Record<Composer, IconName> = { activity: 'activities', notes: 'note', call: 'phone', email: 'mail', files: 'file' };
  const allowed: Record<Composer, boolean> = { activity: can('activities:create'), notes: can('notes:create'), call: can('activities:create'), email: can('inbox:own'), files: can('files:create') };
  const tabs = ([...(notesFirst ? ['notes', 'activity'] : ['activity', 'notes']), 'call', 'email', 'files'] as Composer[]).filter((t) => allowed[t]);
  const composer = tabs.includes(chosen) ? chosen : tabs[0];
  const pick = (t: Composer) => { setComposer(t); setOpenComposer(t !== 'activity'); if (t === 'call') setF((x) => ({ ...x, type: 'call' })); };
  const err = notes.error ?? acts.error ?? files.error ?? events.error ?? a.error;
  return (
    <div>
      {composer && <div className="composer">
        <div className="tabs" role="tablist">{tabs.map((t) => <button key={t} role="tab" className={composer === t ? 'on' : ''} onClick={() => pick(t)}><Icon name={tabIcon[t]} size={16} />{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
        <div className="pane">
          {(composer === 'activity' || composer === 'call') && (can('activities:create') ? (!openComposer ? <button className="ph" onClick={() => setOpenComposer(true)}>Click here to add an activity…</button> : <>
            <div className="chips" style={{ marginBottom: 10 }}>{TYPES.map((t) => <button key={t} className={`pill ${f.type === t ? 'on' : ''}`} onClick={() => setF({ ...f, type: t })}><Icon name={TYPE_ICON[t]!} size={15} />{t}</button>)}</div>
            <input style={{ width: '100%', marginBottom: 8 }} placeholder="Subject" aria-label="Subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} autoFocus />
            <div className="row"><input type="date" aria-label="Due date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /><input type="time" aria-label="Time" value={f.dueTime} onChange={(e) => setF({ ...f, dueTime: e.target.value })} /></div>
            <div className="actions"><Button onClick={() => setOpenComposer(false)}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.subject.trim()} onClick={() => a.run(async () => {
              await post('/activities', { type: f.type, subject: f.subject, dueDate: f.dueDate, dueTime: f.dueTime || null, contactId: contactId ?? (kind === 'contact' ? id : undefined), organizationId: organizationId ?? (kind === 'organization' ? id : undefined), dealId: dealId ?? (kind === 'deal' ? id : undefined), leadId: leadId ?? (kind === 'lead' ? id : undefined) });
              setF({ ...f, subject: '' }); setOpenComposer(false); await refresh();
            })}>Save</Button></div></>) : <div className="muted">Your role cannot add activities.</div>)}
          {composer === 'notes' && (can('notes:create') ? <>
            <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Take a note…" aria-label="New note" style={{ border: 0, outline: 0, minHeight: text ? 90 : 44, resize: 'vertical' }} />
            {text && <div className="actions" style={{ marginTop: 0 }}><Button onClick={() => setText('')} disabled={!text}>Clear</Button><Button variant="primary" busy={a.busy} disabled={!text.trim()} onClick={() => a.run(async () => { await post('/notes', { contentHtml: `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, links: links(kind, id) }); setText(''); await refresh(); })}>Save</Button></div>}</> : <div className="muted">Your role cannot add notes.</div>)}
          {composer === 'email' && <div>Emails you link to this record in the Sales Inbox appear in the timeline below. <a href="/inbox/">Open Sales Inbox</a></div>}
          {composer === 'files' && (can('files:create') ? <FileDrop busy={a.busy} onFiles={(files) => a.run(async () => {
            for (const f of files) await uploadFile(f, links(kind, id));
            await refresh();
          })} /> : <div className="muted">Your role cannot upload files.</div>)}
        </div>
      </div>}
      <ErrorBox error={err} />

      <div className="fhead"><div className="group-h">Focus <Icon name="chevronDown" size={18} /></div><div className="grow" />
        <label className="fhead" style={{ gap: 10, cursor: 'pointer' }}><button type="button" role="switch" aria-checked={expand} aria-label="Expand all items" className={`switch ${expand ? 'on' : ''}`} onClick={() => setExpand(!expand)} /> Expand all items</label></div>
      {openActs.length === 0 && pinned.length === 0 ? <div className="focus-empty"><b>No focus items yet</b><span className="muted">Scheduled activities, pinned notes, email drafts<br />and scheduled emails will appear here.</span>
        {quickSchedule && can('activities:create') ? <QuickSchedule onMore={() => { pick('activity'); setOpenComposer(true); }} onCreate={(body) => a.run(async () => { await post('/activities', { ...body, contactId: contactId ?? (kind === 'contact' ? id : undefined), organizationId: organizationId ?? (kind === 'organization' ? id : undefined), dealId: dealId ?? (kind === 'deal' ? id : undefined), leadId: leadId ?? (kind === 'lead' ? id : undefined) }); await refresh(); })} />
          : <div style={{ marginTop: 14 }}>{can('activities:create') && <a href="#" style={{ fontWeight: 600 }} onClick={(e) => { e.preventDefault(); pick('activity'); setOpenComposer(true); }}><Icon name="plus" size={15} style={{ verticalAlign: -2 }} /> Schedule an activity</a>}</div>}</div>
        : <>{pinned.map((n) => <div key={n.id} className="tl"><span className="dot"><Icon name="note" size={18} /></span>{noteCard(n)}</div>)}{openActs.map((x) => <div key={x.id} className="tl"><span className="dot"><Icon name={TYPE_ICON[x.type] ?? 'clock'} size={18} /></span>{actCard(x)}</div>)}</>}

      <div className="group-h">History <Icon name="chevronDown" size={18} /></div>
      <div className="filters" role="tablist" aria-label="History filter">
        {([['all', 'All'], ...(can('activities:read') ? [['activities', 'Activities']] : []), ...(can('notes:read') ? [['notes', 'Notes']] : []), ...(can('inbox:own') ? [['emails', 'Emails']] : []), ...(can('files:read') ? [['files', 'Files']] : []), ...(linked && can('leads:read') ? [['leads', 'Leads']] : []), ...(linked && can('deals:read') ? [['deals', 'Deals']] : []), ['changelog', 'Changelog']] as [Filter, string][]).map(([k, l]) =>
          <button key={k} role="tab" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}{k !== 'all' && k !== 'changelog' && count(k) > 0 ? ` (${count(k)})` : ''}</button>)}
      </div>
      {shown.length === 0 && <div className="muted" style={{ padding: 12 }}>Nothing here yet.</div>}
      {shown.slice(0, compact ? 20 : 200).map((x) => <div key={x.key} className="tl"><span className="dot"><Icon name={x.icon} size={18} /></span>{x.node}</div>)}
      {editAct && <ActivityModal activity={editAct} onClose={() => setEditAct(null)} onSaved={() => { setEditAct(null); void refresh(); }} />}
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
                                                                                                  
function QuickSchedule({ onCreate, onMore }: { onCreate: (b: { type: string; subject: string; dueDate: string; dueTime: string | null }) => void; onMore: () => void }) {
  const [type, setType] = useState<(typeof TYPES)[number]>('call'); const [subject, setSubject] = useState(''); const [pickType, setPickType] = useState(false);
  const label = type[0]!.toUpperCase() + type.slice(1);
  const at = (k: '1h' | '3h' | 'tomorrow' | 'week') => {
    const d = new Date();
    if (k === '1h' || k === '3h') { d.setHours(d.getHours() + (k === '1h' ? 1 : 3)); return { dueDate: ymd(d), dueTime: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; }
    if (k === 'tomorrow') { d.setDate(d.getDate() + 1); return { dueDate: ymd(d), dueTime: null }; }
    d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return { dueDate: ymd(d), dueTime: null };
  };
  const go = (k: '1h' | '3h' | 'tomorrow' | 'week') => { onCreate({ type, subject: subject.trim() || label, ...at(k) }); setSubject(''); };
  return (
    <div className="quick">
      <div className="fhead">
        <div style={{ position: 'relative' }}><button className="btn sm" aria-label="Activity type" onClick={() => setPickType(!pickType)}><Icon name={TYPE_ICON[type]!} size={16} /><Icon name="chevronDown" size={12} /></button>
          {pickType && <div className="menu" style={{ left: 0, right: 'auto', top: 34 }}>{TYPES.map((t) => <button key={t} onClick={() => { setType(t); setPickType(false); }}><Icon name={TYPE_ICON[t]!} size={16} />{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>}</div>
        <input className="grow" placeholder={label} aria-label="Activity subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="chips2"><button onClick={() => go('1h')}>In 1h</button><button onClick={() => go('3h')}>In 3h</button><button onClick={() => go('tomorrow')}>Tomorrow</button><button onClick={() => go('week')}>Next week</button><button className="blue" onClick={onMore}>+ Other</button></div>
    </div>
  );
}

/** Notes are stored as HTML; turn it back into plain text with its line breaks (the server's contentText collapses them). */
const htmlToText = (html: string) => html
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .trim();
const textToHtml = (text: string) => `<p>${esc(text).replace(/\n/g, '<br>')}</p>`;

function NoteItem({ n, expand, who, onChanged }: { n: Note; expand: boolean; who: (id: string) => string; onChanged: () => Promise<void> }) {
  const { can, me } = useMe(); const a = useAction();
  const [editing, setEditing] = useState(false); const [draft, setDraft] = useState('');
  const [comments, setComments] = useState<NoteComment[] | null>(null); const [showComments, setShowComments] = useState(false); const [reply, setReply] = useState('');
  const text = htmlToText(n.contentHtml) || n.contentText;
  // Same rule as the server: the author may edit, and so may anyone allowed to delete any note.
  const canEdit = can('notes:update') && (n.authorId === me.user.id || can('notes:delete'));
  const canDelete = can('notes:delete') || (n.authorId === me.user.id && can('notes:delete_own'));
  const loadComments = () => a.run(async () => { setComments((await get<Page<NoteComment>>(`/notes/${n.id}/comments`)).items); });
  const link = (label: string, onClick: () => void, color?: string) => <> · <a href="#" style={color ? { color } : undefined} onClick={(e) => { e.preventDefault(); onClick(); }}>{label}</a></>;
  return (
    <div className="item note">
      {editing ? <>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Edit note" autoFocus style={{ width: '100%', minHeight: 90, resize: 'vertical' }} />
        <div className="actions" style={{ marginTop: 6 }}><Button small onClick={() => setEditing(false)}>Cancel</Button>
          <Button small variant="primary" busy={a.busy} disabled={!draft.trim() || draft.trim() === text} onClick={() => a.run(async () => { await patch(`/notes/${n.id}`, { contentHtml: textToHtml(draft.trim()) }); setEditing(false); await onChanged(); })}>Save</Button></div>
      </> : <div className={expand ? '' : 'clamp'} style={{ whiteSpace: 'pre-wrap' }}>{text}</div>}
      <div className="meta">{who(n.authorId)}{n.createdVia === 'api' ? ' (API)' : ''} · {dateTime(n.createdAt)}{n.updatedAt !== n.createdAt && <span title={dateTime(n.updatedAt)}> · edited</span>}
        {!editing && canEdit && link('Edit', () => { setDraft(text); setEditing(true); })}
        {can('notes:update') && link(n.pinned ? 'Unpin' : 'Pin to Focus', () => void a.run(async () => { await patch(`/notes/${n.id}`, { pinned: !n.pinned }); await onChanged(); }))}
        {link(showComments ? 'Hide comments' : comments ? `Comments (${comments.length})` : 'Comments', () => { if (!showComments && !comments) void loadComments(); setShowComments(!showComments); })}
        {canDelete && link('Delete', () => { if (confirm('Delete this note?')) void a.run(async () => { await del(`/notes/${n.id}`); await onChanged(); }); }, 'var(--bad)')}</div>
      <ErrorBox error={a.error} />
      {showComments && <div style={{ marginTop: 8, borderTop: '1px solid #f1e3a0', paddingTop: 8 }}>
        {!comments ? <div className="muted">Loading…</div> : comments.length === 0 && <div className="muted">No comments yet.</div>}
        {comments?.map((c) => <div key={c.id} style={{ marginBottom: 6 }}><div style={{ whiteSpace: 'pre-wrap' }}>{c.content}</div><div className="meta">{who(c.authorId)} · {dateTime(c.createdAt)}</div></div>)}
        {can('notes:create') && <div className="row" style={{ alignItems: 'flex-start' }}><textarea value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Add a comment" aria-label="Add a comment" maxLength={5000} style={{ flex: 1, minHeight: 38, resize: 'vertical' }} />
          <Button small variant="primary" busy={a.busy} disabled={!reply.trim()} onClick={() => a.run(async () => { const c = await post<NoteComment>(`/notes/${n.id}/comments`, { content: reply.trim() }); setComments((x) => [...(x ?? []), c]); setReply(''); })}>Comment</Button></div>}
      </div>}
    </div>
  );
}

// Browsers often leave the type empty for .md and .csv files; fall back on the extension so the server's type list accepts them.
const BY_EXT: Record<string, string> = { md: 'text/markdown', csv: 'text/csv', txt: 'text/plain', pdf: 'application/pdf', zip: 'application/zip' };
// Copies of the server's limits in shared/types/file.ts. The shared folder is CommonJS, so the browser
// bundle can import only its types; the `satisfies` check fails typecheck if this list drifts from the server's.
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED_MIME = [
  'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv', 'text/markdown',
  'application/zip', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
] as const satisfies Readonly<typeof ServerMime>;
const ALLOWED = new Set<string>(ALLOWED_MIME);
const MAX_MB = MAX_UPLOAD_BYTES / 1024 / 1024;

/** Upload area: click to pick or drop files on it. Checks size and type first, with the same limits the server enforces. */
function FileDrop({ busy, onFiles }: { busy: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null); const [over, setOver] = useState(false); const [problems, setProblems] = useState<string[]>([]);
  const take = (list: FileList | null) => {
    const ok: File[] = []; const bad: string[] = [];
    for (const f of Array.from(list ?? [])) {
      const type = f.type || BY_EXT[f.name.split('.').pop()?.toLowerCase() ?? ''] || '';
      if (f.size === 0) bad.push(`${f.name}: the file is empty`);
      else if (f.size > MAX_UPLOAD_BYTES) bad.push(`${f.name}: larger than ${MAX_MB} MB`);
      else if (!ALLOWED.has(type)) bad.push(`${f.name}: this file type is not allowed`);
      else ok.push(type === f.type ? f : new File([f], f.name, { type }));
    }
    setProblems(bad);
    if (ok.length) onFiles(ok);
  };
  const drag = (e: DragEvent, on: boolean) => { e.preventDefault(); e.stopPropagation(); setOver(on); };
  return <>
    <input ref={input} type="file" multiple hidden onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
    <div role="button" tabIndex={0} aria-label="Upload files" onClick={() => !busy && input.current?.click()} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !busy && input.current?.click()}
      onDragEnter={(e) => drag(e, true)} onDragOver={(e) => drag(e, true)} onDragLeave={(e) => drag(e, false)} onDrop={(e) => { drag(e, false); if (!busy) take(e.dataTransfer.files); }}
      style={{ border: `2px dashed ${over ? 'var(--link)' : 'var(--line)'}`, background: over ? 'var(--sel)' : undefined, borderRadius: 10, padding: '18px 12px', textAlign: 'center', cursor: busy ? 'wait' : 'pointer' }}>
      <Icon name="file" size={20} /><div style={{ fontWeight: 600, marginTop: 4 }}>{busy ? 'Uploading…' : 'Drop files here or click to choose'}</div>
      <div className="muted" style={{ fontSize: 12.5 }}>PDF, images, Office documents, text, CSV, Markdown or ZIP · up to {MAX_MB} MB each</div>
    </div>
    {problems.length > 0 && <div className="err" role="alert" style={{ marginTop: 8 }}>{problems.map((p) => <div key={p}>{p}</div>)}</div>}
  </>;
}
