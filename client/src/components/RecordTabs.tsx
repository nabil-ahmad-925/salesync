'use client';
import { ask } from '@/lib/feedback';
import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { get, post, patch, del, uploadFile, type Page } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { useMore } from '@/lib/paging';
import { getAll } from './deals/names';
import { IconAction, dateOnly, money, Button, ErrorBox, Loading, Spinner, dateTime, useAction } from './ui';
import { Pop, useMe } from './AppShell';
import { dayText, localDay, timeText } from '@/lib/dates';
import { useRef_ } from './Ref';
import { fieldLabel } from '@/lib/problems';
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
  created: (e) => `Created${e.meta.name ? ` “${e.meta.name}”` : ''}`, updated: () => 'Updated', status_changed: (e) => `Status changed${e.changes[0] ? ` (${String(e.changes[0].from)} → ${String(e.changes[0].to)})` : ''}`,
  outreach_sent: () => 'Outreach sent', reply_received: () => 'Reply received', deal_created: () => 'Deal created', lead_created: () => 'Lead created', lead_converted: () => 'Lead converted to a deal',
  deal_won: () => 'Deal won', deal_lost: () => 'Deal lost', note_added: () => 'Note added', email_sent: (e) => `Email sent: ${e.meta.subject ?? ''}`, email_received: (e) => `Email received: ${e.meta.subject ?? ''}`, deleted: () => 'Deleted',
};

type Names = ReturnType<typeof useRef_>;
function describe(e: CrmEvent, ref: Names): string {
  const change = (field: string) => e.changes.find((c) => c.field === field);
  if (e.type === 'stage_changed') {
    const stage = change('stageId'); const line = change('pipelineId'); const all = ref.pipelines.flatMap((p) => p.stages);
    const name = (id: unknown) => all.find((s) => s.id === id)?.name ?? 'a deleted stage'; const pipe = (id: unknown) => { const p = line && ref.pipelines.find((x) => x.id === id); return p ? ` (${p.name})` : ''; };
    if (!stage) return 'Moved to another stage';
    return stage.from ? `Moved from ${name(stage.from)}${pipe(line?.from)} to ${name(stage.to)}${pipe(line?.to)}` : `Moved to ${name(stage.to)}${pipe(line?.to)}`;
  }
  if (e.type !== 'updated' || !e.changes.length) return (DESCRIBE[e.type] ?? (() => { const t = e.type.replace(/_/g, ' '); return t[0]!.toUpperCase() + t.slice(1); }))(e);
  const lists: Record<string, { id: string; name?: string; label?: string }[]> = { ownerId: ref.users, sourceChannelId: ref.channels, statusId: ref.statuses, industryId: ref.industries };
  const show = (field: string, v: unknown): string | undefined => {
    if (v === null || v === undefined || v === '') return 'empty';
    if (lists[field]) { const x = lists[field].find((i) => i.id === v); return x?.name ?? x?.label; }
    if (typeof v === 'number') return String(v); if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (typeof v === 'string') return /Id$|Html$/.test(field) || v.length > 80 ? undefined : /^\d{4}-\d{2}-\d{2}$/.test(v) ? dateOnly(v) : v;
    if (typeof v === 'object' && 'amount' in v && 'currency' in v) return money(v as { amount: number; currency: string });
    return undefined;
  };
  const plural: Record<string, string> = { followerIds: 'Followers', participantIds: 'Participants', phones: 'Phone', emails: 'Email' };
  return e.changes.map((c) => { const label = plural[c.field] ?? fieldLabel(c.field); const from = show(c.field, c.from); const to = show(c.field, c.to); return from && to ? `${label}: ${from} → ${to}` : `${label} changed`; }).join('\n');
}

type Composer = 'activity' | 'notes' | 'call' | 'email' | 'files';
type Filter = 'all' | 'activities' | 'notes' | 'emails' | 'files' | 'leads' | 'deals' | 'changelog';
export interface LinkedRecord { kind: 'leads' | 'deals'; id: string; title: string; at: string }
interface Entry { key: string; at: string; kind: Exclude<Filter, 'all'>; node: ReactNode; icon: IconName; note?: boolean }

const PARAM_AREA = { contact: 'contacts', organization: 'organizations', lead: 'leads', deal: 'deals' } as const;

export function RecordTabs({ kind, id, contactId, organizationId, dealId, leadId, onChanged, compact, notesFirst, quickSchedule, linked, related }: { kind: RecordKind; id: string; contactId?: string | null; organizationId?: string | null; dealId?: string | null; leadId?: string | null; onChanged?: () => void; compact?: boolean; notesFirst?: boolean; quickSchedule?: boolean; linked?: LinkedRecord[]; related?: { contact?: string; organization?: string } }) {
  const { can, me } = useMe(); const ref = useRef_(); const { users } = ref;
  const q = { [PARAM[kind]]: id };
  const none = { items: [] as never[] };
  const notes = useMore<Note>(async (cursor, limit) => (can('notes:read') ? get<Page<Note>>('/notes', { ...q, cursor, limit }) : none), [kind, id]);
  const acts = useMore<Activity>(async (cursor, limit) => (can('activities:read') ? get<Page<Activity>>('/activities', { ...q, cursor, limit }) : none), [kind, id]);
  const files = useMore<FileRecord>(async (cursor, limit) => (can('files:read') ? get<Page<FileRecord>>('/files', { ...q, cursor, limit }) : none), [kind, id]);
  const mails = useMore<EmailThread>(async (cursor, limit) => (can('inbox:own') ? get<Page<EmailThread>>('/inbox/threads', { ...q, cursor, limit }) : none), [kind, id]);
  const events = useMore<CrmEvent>(async (cursor, limit) => (can(`${PARAM_AREA[kind]}:read`) ? get<Page<CrmEvent>>('/history', { entityType: kind, entityId: id, cursor, limit }) : none), [kind, id]);
  // Everything still open or pinned belongs in Focus, however old, so it does not wait for the history to reach it.
  const focus = useFetch(async () => {
    const [open, pins] = await Promise.all([can('activities:read') ? getAll<Activity>('/activities', { ...q, done: false }) : none, can('notes:read') ? getAll<Note>('/notes', { ...q, pinned: true }) : none]);
    return { open: open.items.filter((x) => !x.done), pins: pins.items.filter((n) => n.pinned) };
  }, [kind, id]);
  const [chosen, setComposer] = useState<Composer>(notesFirst ? 'notes' : 'activity'); const [expand, setExpand] = useState(false); const [filter, setFilter] = useState<Filter>('all'); const [openComposer, setOpenComposer] = useState(false);
  const a = useAction(); const [editAct, setEditAct] = useState<Activity | null>(null);
  const [text, setText] = useState(''); const [f, setF] = useState({ type: 'call' as (typeof TYPES)[number], subject: '', dueDate: localDay(), dueTime: '' });
  const who = (uid: string) => users.find((u) => u.id === uid)?.name ?? 'Someone';
  const refresh = async () => { await Promise.all([focus.reload(), notes.reload(), acts.reload(), files.reload(), events.reload()]); onChanged?.(); };
  const [going, setGoing] = useState<string | null>(null);
  const onItem = (itemId: string, work: () => Promise<unknown>) => { setGoing(itemId); return a.run(work).finally(() => setGoing(null)); };
  const toggleDone = (x: Activity) => onItem(x.id, async () => { await post(`/activities/${x.id}/done`, { done: !x.done }); await refresh(); });
  const download = (x: FileRecord) => onItem(x.id, async () => { const { url } = await get<{ url: string }>(`/files/${x.id}/download-url`); window.open(url, '_blank', 'noopener'); });
  const [focusOpen, setFocusOpen] = useState(true); const [historyOpen, setHistoryOpen] = useState(true);
  const loading = focus.loading && !focus.data;

  const openActs = [...(focus.data?.open ?? [])].sort((p, q2) => `${p.dueDate} ${p.dueTime ?? ''}`.localeCompare(`${q2.dueDate} ${q2.dueTime ?? ''}`));
  const pinned = focus.data?.pins ?? [];
  const today = localDay();

  const noteCard = (n: Note) => <NoteItem n={n} expand={expand} who={who} onChanged={refresh} />;
  const actCard = (x: Activity) => (
    <div className="item" style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
      <button className={`done-dot ${x.done ? 'on' : ''}`} disabled={!can('activities:update') || !!going} aria-label={`Mark ${x.subject} ${x.done ? 'not done' : 'done'}`} onClick={() => void toggleDone(x)}>{going === x.id ? <Spinner size={12} /> : x.done && <Icon name="check" size={13} />}</button>
      <div><button className="linkish" title="Open activity" onClick={() => setEditAct(x)} style={{ fontWeight: 600, textAlign: 'left', textDecoration: x.done ? 'line-through' : undefined, color: !x.done && x.dueDate < today ? 'var(--bad)' : 'var(--text)' }}>{x.subject}</button>
        <div className="meta">{x.type[0]!.toUpperCase() + x.type.slice(1)} · {dayText(x.dueDate)}{x.dueTime ? `, ${timeText(x.dueTime)}` : ''} · {who(x.ownerId)}{related?.contact && x.contactId === contactId && <> · <Icon name="contact" size={12} /> {related.contact}</>}{related?.organization && x.organizationId === organizationId && <> · <Icon name="org" size={12} /> {related.organization}</>}</div></div></div>
  );

  const entries: Entry[] = useMemo(() => {
    const e: Entry[] = [];
    for (const x of acts.items) e.push({ key: `a${x.id}`, at: x.doneAt ?? x.createdAt, kind: 'activities', icon: TYPE_ICON[x.type] ?? 'clock', node: actCard(x) });
    for (const n of notes.items) e.push({ key: `n${n.id}`, at: n.createdAt, kind: 'notes', icon: 'note', note: true, node: noteCard(n) });
    for (const t of mails.items) e.push({ key: `m${t.id}`, at: t.lastMessageAt, kind: 'emails', icon: 'mail', node: <div className="item"><b>{t.subject}</b><div className="muted">{t.snippet}</div><div className="meta">{t.messageCount} message{t.messageCount === 1 ? '' : 's'} · {dateTime(t.lastMessageAt)}</div></div> });
    for (const x of files.items) e.push({ key: `f${x.id}`, at: x.createdAt, kind: 'files', icon: 'file', node: <div className="item"><a href="#" onClick={(ev) => { ev.preventDefault(); void download(x); }}>{x.name}</a> <span className="muted">{(x.sizeBytes / 1024).toFixed(0)} KB</span> {going === x.id && <Spinner size={13} />}
      {can('files:delete') && <> <IconAction danger icon="trash" label={`Delete ${x.name}`} disabled={!!going} onClick={async () => { if (await ask(`Delete ${x.name}?`)) await onItem(x.id, async () => { await del(`/files/${x.id}`); await refresh(); }); }} /></>}<div className="meta">{dateTime(x.createdAt)}</div></div> });
    for (const v of events.items) e.push({ key: `e${v.id}`, at: v.at, kind: 'changelog', icon: 'clock', node: <div className="item"><span style={{ whiteSpace: 'pre-line' }}>{describe(v, ref)}</span><div className="meta">{who(v.actorId)} · {dateTime(v.at)}</div></div> });
    for (const x of linked ?? []) e.push({ key: `l${x.id}`, at: x.at, kind: x.kind, icon: x.kind === 'deals' ? 'deals' : 'leads', node: <div className="item"><a href={`/${x.kind}/${x.id}/`}><b>{x.title}</b></a><div className="meta">{x.kind === 'deals' ? 'Deal' : 'Lead'} created · {dateTime(x.at)}</div></div> });
    return e.sort((p, q2) => q2.at.localeCompare(p.at));
  }, [acts.items, notes.items, mails.items, files.items, events.items, users, ref.pipelines, expand, linked, going]);                                                   
  const sources = { activities: acts, notes, emails: mails, files, changelog: events };
  const count = (k: Filter) => entries.filter((x) => x.kind === k).length;
  // Each kind is loaded to its own depth. Under "All", entries older than the shallowest one wait, so none turns up later above what is already read.
  const oldest = (xs: { createdAt?: string; at?: string }[]) => xs.reduce((min, x) => { const at = x.createdAt ?? x.at ?? ''; return !min || at < min ? at : min; }, '');
  const unfinished = Object.values(sources).filter((s) => s.more); const since = unfinished.map((s) => oldest(s.items)).sort().at(-1) ?? '';
  const shown = entries.filter((x) => (filter === 'all' ? x.at >= since : x.kind === filter));
  const [cap, setCap] = useState(compact ? 20 : Infinity);
  const deeper = filter === 'all' ? unfinished : unfinished.filter((s) => s === sources[filter as keyof typeof sources]);
  const older = () => { setCap(Infinity); if (shown.length <= cap) for (const s of deeper) void s.loadMore(); };
  const tabIcon: Record<Composer, IconName> = { activity: 'activities', notes: 'note', call: 'phone', email: 'mail', files: 'file' };
  const allowed: Record<Composer, boolean> = { activity: can('activities:create'), notes: can('notes:create'), call: can('activities:create'), email: can('inbox:own'), files: can('files:create') };
  const tabs = ([...(notesFirst ? ['notes', 'activity'] : ['activity', 'notes']), 'call', 'email', 'files'] as Composer[]).filter((t) => allowed[t]);
  const composer = tabs.includes(chosen) ? chosen : tabs[0];
  const pick = (t: Composer) => { setComposer(t); setOpenComposer(t !== 'activity'); if (t === 'call') setF((x) => ({ ...x, type: 'call' })); };
  const err = focus.error ?? notes.error ?? acts.error ?? files.error ?? mails.error ?? events.error ?? a.error;
  return (
    <div>
      {composer && <div className="composer">
        <div className="tabs" role="tablist">{tabs.map((t) => <button key={t} role="tab" className={composer === t ? 'on' : ''} onClick={() => pick(t)}><Icon name={tabIcon[t]} size={16} />{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
        <div className="pane">
          {(composer === 'activity' || composer === 'call') && (can('activities:create') ? (!openComposer ? <button className="ph" onClick={() => setOpenComposer(true)}>{composer === 'call' ? 'Click here to log a call…' : 'Click here to add an activity…'}</button> : <>
            <div className="chips" style={{ marginBottom: 10 }}>{TYPES.map((t) => <button key={t} className={`pill ${f.type === t ? 'on' : ''}`} onClick={() => setF({ ...f, type: t })}><Icon name={TYPE_ICON[t]!} size={15} />{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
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

      <div className="fhead"><button type="button" className="group-h" aria-expanded={focusOpen} onClick={() => setFocusOpen(!focusOpen)}>Focus <Icon name={focusOpen ? 'chevronDown' : 'chevronRight'} size={18} /></button><div className="grow" />
        <label className="fhead" style={{ gap: 10, cursor: 'pointer' }}><button type="button" role="switch" aria-checked={expand} aria-label="Expand all items" className={`switch ${expand ? 'on' : ''}`} onClick={() => setExpand(!expand)} /> Expand all items</label></div>
      {!focusOpen ? null : loading ? <Loading small label="Loading focus items…" /> : openActs.length === 0 && pinned.length === 0 ? <div className="focus-empty"><b>No focus items yet</b><span className="muted">Scheduled activities, pinned notes, email drafts<br />and scheduled emails will appear here.</span>
        {quickSchedule && can('activities:create') ? <QuickSchedule busy={a.busy} onMore={() => { pick('activity'); setOpenComposer(true); }} onCreate={(body) => a.run(async () => { await post('/activities', { ...body, contactId: contactId ?? (kind === 'contact' ? id : undefined), organizationId: organizationId ?? (kind === 'organization' ? id : undefined), dealId: dealId ?? (kind === 'deal' ? id : undefined), leadId: leadId ?? (kind === 'lead' ? id : undefined) }); await refresh(); })} />
          : <div style={{ marginTop: 14 }}>{can('activities:create') && <a href="#" style={{ fontWeight: 600 }} onClick={(e) => { e.preventDefault(); pick('activity'); setOpenComposer(true); }}><Icon name="plus" size={15} style={{ verticalAlign: -2 }} /> Schedule an activity</a>}</div>}</div>
        : <>{pinned.map((n) => <div key={n.id} className="tl"><span className="dot"><Icon name="note" size={18} /></span>{noteCard(n)}</div>)}{openActs.map((x) => <div key={x.id} className="tl"><span className="dot"><Icon name={TYPE_ICON[x.type] ?? 'clock'} size={18} /></span>{actCard(x)}</div>)}</>}

      <button type="button" className="group-h" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>History <Icon name={historyOpen ? 'chevronDown' : 'chevronRight'} size={18} /></button>
      {historyOpen && <><div className="filters" role="tablist" aria-label="History filter">
        {([['all', 'All'], ...(can('activities:read') ? [['activities', 'Activities']] : []), ...(can('notes:read') ? [['notes', 'Notes']] : []), ...(can('inbox:own') ? [['emails', 'Emails']] : []), ...(can('files:read') ? [['files', 'Files']] : []), ...(linked && can('leads:read') ? [['leads', 'Leads']] : []), ...(linked && can('deals:read') ? [['deals', 'Deals']] : []), ['changelog', 'Changelog']] as [Filter, string][]).map(([k, l]) =>
          <button key={k} role="tab" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}{k !== 'all' && k !== 'changelog' && count(k) > 0 ? ` (${count(k)}${sources[k as keyof typeof sources]?.more ? '+' : ''})` : ''}</button>)}
      </div>
      {[acts, notes, mails, files, events].some((x) => x.loading && !x.ready) ? <Loading small label="Loading history…" /> : shown.length === 0 && <div className="muted" style={{ padding: 12 }}>Nothing here yet.</div>}
      {shown.slice(0, cap).map((x) => <div key={x.key} className="tl"><span className="dot"><Icon name={x.icon} size={18} /></span>{x.node}</div>)}
      {(deeper.some((s) => s.ready) || shown.length > cap) && <div className="loadmore"><Button small busy={deeper.some((s) => s.loading)} onClick={older}>Load older</Button></div>}</>}
      {editAct && <ActivityModal activity={editAct} onClose={() => setEditAct(null)} onSaved={() => { setEditAct(null); void refresh(); }} />}
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function QuickSchedule({ busy, onCreate, onMore }: { busy: boolean; onCreate: (b: { type: string; subject: string; dueDate: string; dueTime: string | null }) => void; onMore: () => void }) {
  const [type, setType] = useState<(typeof TYPES)[number]>('call'); const [subject, setSubject] = useState('');
  const label = type[0]!.toUpperCase() + type.slice(1);
  const at = (k: '1h' | '3h' | 'tomorrow' | 'week') => {
    const d = new Date();
    if (k === '1h' || k === '3h') { d.setHours(d.getHours() + (k === '1h' ? 1 : 3)); return { dueDate: ymd(d), dueTime: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; }
    if (k === 'tomorrow') { d.setDate(d.getDate() + 1); return { dueDate: ymd(d), dueTime: null }; }
    d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return { dueDate: ymd(d), dueTime: null };
  };
  const go = (k: '1h' | '3h' | 'tomorrow' | 'week') => { onCreate({ type, subject: subject.trim() || label, ...at(k) }); setSubject(''); };
  return (
    <div className="quickcard" data-noguard>
      <div className="fhead">
        <Pop align="left" trigger={(t) => <button className="btn sm" aria-label="Activity type" onClick={t}><Icon name={TYPE_ICON[type]!} size={16} /><Icon name="chevronDown" size={12} /></button>}>
          {TYPES.map((t) => <button key={t} onClick={() => setType(t)}><Icon name={TYPE_ICON[t]!} size={16} />{t[0]!.toUpperCase() + t.slice(1)}</button>)}</Pop>
        <input className="grow" placeholder={label} aria-label="Activity subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="chips2">{([['1h', 'In 1h'], ['3h', 'In 3h'], ['tomorrow', 'Tomorrow'], ['week', 'Next week']] as const).map(([k, l]) => <button key={k} disabled={busy} onClick={() => go(k)}>{l}</button>)}{busy && <Spinner />}<button className="blue" onClick={onMore}>+ Other</button></div>
    </div>
  );
}

const htmlToText = (html: string) => html
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .trim();
const textToHtml = (text: string) => `<p>${esc(text).replace(/\n/g, '<br>')}</p>`;

function NoteItem({ n, expand, who, onChanged }: { n: Note; expand: boolean; who: (id: string) => string; onChanged: () => Promise<void> }) {
  const { can, me } = useMe(); const a = useAction();
  const [editing, setEditing] = useState(false); const [draft, setDraft] = useState('');
  const [showComments, setShowComments] = useState(false); 
  const text = htmlToText(n.contentHtml) || n.contentText;
  const canEdit = can('notes:update') && (n.authorId === me.user.id || can('notes:delete'));
  const canDelete = can('notes:delete') || (n.authorId === me.user.id && can('notes:delete_own'));
  const link = (label: string, onClick: () => void) => <> · <a href="#" onClick={(e) => { e.preventDefault(); onClick(); }}>{label}</a></>;
  return (
    <div className="item note">
      {editing ? <>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Edit note" autoFocus style={{ width: '100%', minHeight: 90, resize: 'vertical' }} />
        <div className="actions" style={{ marginTop: 6 }}><Button small onClick={() => setEditing(false)}>Cancel</Button>
          <Button small variant="primary" busy={a.busy} disabled={!draft.trim() || draft.trim() === text} onClick={() => a.run(async () => { await patch(`/notes/${n.id}`, { contentHtml: textToHtml(draft.trim()) }); setEditing(false); await onChanged(); })}>Save</Button></div>
      </> : <div className={expand ? '' : 'clamp'} style={{ whiteSpace: 'pre-wrap' }}>{text}</div>}
      <div className="meta">{who(n.authorId)}{n.createdVia === 'api' ? ' (API)' : ''} · {dateTime(n.createdAt)}{n.updatedAt !== n.createdAt && <span title={dateTime(n.updatedAt)}> · edited</span>}
        {can('notes:update') && link(n.pinned ? 'Unpin' : 'Pin to Focus', () => void a.run(async () => { await patch(`/notes/${n.id}`, { pinned: !n.pinned }); await onChanged(); }))}
        {link(showComments ? 'Hide comments' : 'Comments', () => setShowComments(!showComments))}
        {' '}{!editing && canEdit && <IconAction icon="pencil" label="Edit note" onClick={() => { setDraft(text); setEditing(true); }} />}
        {canDelete && <IconAction danger icon="trash" label="Delete note" disabled={a.busy} onClick={async () => { if (await ask('Delete this note?')) void a.run(async () => { await del(`/notes/${n.id}`); await onChanged(); }); }} />}</div>
      <ErrorBox error={a.error} />
      {showComments && <NoteComments id={n.id} who={who} />}
    </div>
  );
}

function NoteComments({ id, who }: { id: string; who: (id: string) => string }) {
  const { can } = useMe(); const a = useAction(); const [reply, setReply] = useState('');
  const list = useMore<NoteComment>((cursor, limit) => get<Page<NoteComment>>(`/notes/${id}/comments`, { sort: 'desc', cursor, limit }), [id], 20);
  return (
      <div style={{ marginTop: 8, borderTop: '1px solid #f1e3a0', paddingTop: 8 }}>
        <ErrorBox error={list.error ?? a.error} />
        {!list.ready ? !list.error && <Loading small /> : list.items.length === 0 && <div className="muted">No comments yet.</div>}
        {list.more && <div className="loadmore"><Button small busy={list.loading} onClick={() => void list.loadMore()}>Load older comments</Button></div>}
        {[...list.items].reverse().map((c) => <div key={c.id} style={{ marginBottom: 6 }}><div style={{ whiteSpace: 'pre-wrap' }}>{c.content}</div><div className="meta">{who(c.authorId)} · {dateTime(c.createdAt)}</div></div>)}
        {can('notes:create') && <div className="row" style={{ alignItems: 'flex-start' }}><textarea value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Add a comment" aria-label="Add a comment" maxLength={5000} style={{ flex: 1, minHeight: 38, resize: 'vertical' }} />
          <Button small variant="primary" busy={a.busy} disabled={!reply.trim()} onClick={() => a.run(async () => { await post(`/notes/${id}/comments`, { content: reply.trim() }); setReply(''); await list.reload(); })}>Comment</Button></div>}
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
