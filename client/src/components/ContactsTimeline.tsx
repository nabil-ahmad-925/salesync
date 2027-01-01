'use client';
import { useCallback, useEffect, useState } from 'react';
import { get, type Page } from '@/lib/api/client';
import { Button, Empty, ErrorBox, Loading, initials } from './ui';
import { useMe } from './AppShell';
import { useRef_ } from './Ref';
import { Icon, type IconName } from './icons';
import { ActivityModal } from './ActivityModal';
import { getAll } from './deals/names';
import type { Activity } from '@shared/types/activity';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';
import type { Deal } from '@shared/types/deal';
import type { Note } from '@shared/types/note';
import type { EmailThread } from '@shared/types/email';

type Who = 'person' | 'organization';
const CHIPS: [string, string, IconName][] = [['deals', 'Deals', 'deals'], ['emails', 'Emails', 'mail'], ['notes', 'Notes', 'note'], ['call', 'Call', 'phone'], ['meeting', 'Meeting', 'meeting'], ['task', 'Task', 'clock'], ['deadline', 'Deadline', 'flag'], ['email', 'Email', 'inboxTray']];
const ICONS: Record<string, IconName> = { ...Object.fromEntries(CHIPS.map(([k, , i]) => [k, i])), lunch: 'lunch' };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
interface Mark { key: string; who: string; day: string; type: string; title: string; href?: string; activity?: Activity; state?: 'done' | 'over' }
type Row = (Contact | Organization) & { organizationId?: string | null };

/** People or organizations against a month-by-month line of everything that happened with them. */
export function ContactsTimeline({ onAdd }: { onAdd?: (who: Who) => void }) {
  const { can, me } = useMe(); const { users } = useRef_();
  const [who, setWho] = useState<Who>(can('contacts:read') ? 'person' : 'organization'); const [back, setBack] = useState(3); const [owner, setOwner] = useState(''); const [on, setOn] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>(); const [marks, setMarks] = useState<Mark[]>([]); const [orgs, setOrgs] = useState<Record<string, string>>({}); const [linked, setLinked] = useState<Record<string, string>>({}); const [more, setMore] = useState(false);
  const [error, setError] = useState<unknown>(); const [modal, setModal] = useState<{ activity?: Activity; row?: Row } | null>(null); const [tick, setTick] = useState(0);

  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - back + 1, 1); const end = new Date(now.getFullYear(), now.getMonth() + 2, 0);
  const months = Array.from({ length: back + 1 }, (_, i) => new Date(start.getFullYear(), start.getMonth() + i, 1));
  const from = ymd(start); const to = ymd(end); const today = ymd(now);
  const at = (day: string) => `${Math.min(99, Math.max(0, ((Date.parse(day) - Date.parse(from)) / (Date.parse(to) - Date.parse(from) + 86_400_000)) * 100))}%`;

  const load = useCallback(async () => {
    setRows(undefined);
    try {
      const none = { items: [] };
      const [list, organizations, acts, deals, mails] = await Promise.all([
        get<Page<Row>>(who === 'person' ? '/contacts' : '/organizations', { limit: 100, ownerId: owner || undefined }),
        can('organizations:read') ? get<Page<Organization>>('/organizations', { limit: 200 }) : Promise.resolve(none as Page<Organization>),
        can('activities:read') ? get<Page<Activity>>('/activities', { from, to, limit: 500 }) : Promise.resolve(none as Page<Activity>),
        can('deals:read') ? get<Page<Deal>>('/deals', { limit: 200 }) : Promise.resolve(none as Page<Deal>),
        can('inbox:own') ? get<Page<EmailThread>>('/inbox/threads', { limit: 100 }).catch(() => none as Page<EmailThread>) : Promise.resolve(none as Page<EmailThread>),
      ]);
      // An organization's row names the person linked to it.
      const persons = who === 'organization' && can('contacts:read') ? (await getAll<Contact>('/contacts', {}, 5).catch(() => ({ items: [] as Contact[] }))).items : [];
      const byOrg: Record<string, string[]> = {};
      for (const p of persons) if (p.organizationId) (byOrg[p.organizationId] ??= []).push(p.name);
      setLinked(Object.fromEntries(Object.entries(byOrg).map(([id, n]) => [id, n.length > 1 ? `${n[0]} +${n.length - 1}` : n[0]!])));
      // Notes can only be listed record by record.
      const notes = !can('notes:read') ? [] : await Promise.all(list.items.slice(0, 50).map((r) => get<Page<Note>>('/notes', who === 'person' ? { contactId: r.id } : { organizationId: r.id }).then((n) => n.items.map((note) => ({ note, id: r.id }))).catch(() => [])));
      const link = (x: { contactId?: string | null; organizationId?: string | null }) => (who === 'person' ? x.contactId : x.organizationId);
      const all: Mark[] = [];
      for (const a of acts.items) { const id = link(a); if (id) all.push({ key: a.id, who: id, day: a.dueDate, type: a.type, title: a.subject, activity: a, state: a.done ? 'done' : a.dueDate < today ? 'over' : undefined }); }
      for (const d of deals.items) { const id = link(d); if (id) all.push({ key: d.id, who: id, day: d.createdAt.slice(0, 10), type: 'deals', title: `Deal: ${d.title}`, href: `/deals/${d.id}/` }); }
      for (const t of mails.items) for (const id of who === 'person' ? t.links.contactIds : t.links.organizationIds) all.push({ key: `${t.id}-${id}`, who: id, day: t.lastMessageAt.slice(0, 10), type: 'emails', title: t.subject, href: '/inbox/' });
      for (const n of notes.flat()) all.push({ key: `${n.note.id}-${n.id}`, who: n.id, day: n.note.createdAt.slice(0, 10), type: 'notes', title: n.note.contentText.slice(0, 80), href: `/${who === 'person' ? 'contacts' : 'organizations'}/${n.id}/` });
      setOrgs(Object.fromEntries(organizations.items.map((o) => [o.id, o.name]))); setMarks(all.filter((m) => m.day >= from && m.day <= to)); setRows(list.items); setMore(!!list.nextCursor); setError(undefined);
    } catch (e) { setError(e); setRows([]); }
  }, [who, owner, from, to]);
  useEffect(() => { void load(); }, [load, tick]);

  const noun = who === 'person' ? ['person', 'people'] : ['organization', 'organizations'];
  const toggle = (k: string) => setOn(on.includes(k) ? on.filter((x) => x !== k) : [...on, k]);
  return (
    <>
      <div className="bar">
        <div className="seg" role="group" aria-label="Show">{([['person', 'contact', 'People'], ['organization', 'org', 'Organizations']] as const).filter(([v]) => can(v === 'person' ? 'contacts:read' : 'organizations:read')).map(([v, icon, l]) =>
          <button key={v} className={who === v ? 'on' : ''} aria-label={l} title={l} aria-pressed={who === v} onClick={() => setWho(v)}><Icon name={icon} /></button>)}</div>
        {onAdd && can(who === 'person' ? 'contacts:create' : 'organizations:create') && <Button variant="primary" onClick={() => onAdd(who)}><Icon name="plus" size={16} /> {who === 'person' ? 'Person' : 'Organization'}</Button>}
        <div className="grow" />
        <span className="count"><b>{rows?.length ?? 0}{more ? '+' : ''} {rows?.length === 1 ? noun[0] : noun[1]}</b></span>
        <select aria-label="Period" value={back} onChange={(e) => setBack(Number(e.target.value))}>{[1, 3, 6, 12].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'month' : 'months'} back</option>)}</select>
        <select aria-label="Owner" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Everyone</option><option value={me.user.id}>{me.user.name}</option>{users.filter((u) => u.id !== me.user.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      </div>
      <div className="tlchips" role="group" aria-label="Show on the timeline">
        <button className={on.length === 0 ? 'on' : ''} aria-pressed={on.length === 0} onClick={() => setOn([])}>All</button>
        {CHIPS.map(([k, l, icon]) => <button key={k} className={on.includes(k) ? 'on' : ''} aria-pressed={on.includes(k)} onClick={() => toggle(k)}><Icon name={icon} size={14} /> {l}</button>)}
      </div>
      <ErrorBox error={error} />
      {!rows ? <Loading /> : rows.length === 0 ? <Empty>No {noun[1]} to show.</Empty> : <div className="ctl">
        <div className="ctl-row head"><div className="ctl-name">{noun[1]}</div><div className="ctl-track">{months.map((m) => <span key={ymd(m)} className="ctl-month">{m.toLocaleDateString(undefined, { month: 'long' })}</span>)}
          <span className="ctl-today label" style={{ left: at(today) }}>Today</span></div><div className="ctl-add" /></div>
        {rows.map((r) => <div key={r.id} className="ctl-row">
          <div className="ctl-name"><span className="avatar" aria-hidden="true">{initials(r.name)}</span><div><a href={`/${who === 'person' ? 'contacts' : 'organizations'}/${r.id}/`}>{r.name}</a>
            {r.organizationId && <div className="muted"><Icon name="org" size={12} /> {orgs[r.organizationId]}</div>}
            {who === 'organization' && linked[r.id] && <div className="muted"><Icon name="contact" size={12} /> {linked[r.id]}</div>}</div></div>
          <div className="ctl-track"><span className="ctl-line" /><span className="ctl-today" style={{ left: at(today) }} />
            {marks.filter((m) => m.who === r.id && (on.length === 0 || on.includes(m.type))).map((m) => {
              const body = <Icon name={ICONS[m.type] ?? 'activities'} size={13} />; const title = `${m.title} · ${m.day}${m.state === 'done' ? ' · done' : m.state === 'over' ? ' · overdue' : ''}`;
              return m.activity ? <button key={m.key} className={`ctl-mark ${m.state ?? ''}`} style={{ left: at(m.day) }} title={title} aria-label={title} onClick={() => setModal({ activity: m.activity })}>{body}</button>
                : <a key={m.key} className="ctl-mark" style={{ left: at(m.day) }} title={title} aria-label={title} href={m.href}>{body}</a>;
            })}</div>
          <div className="ctl-add">{can('activities:create') && <button className="tbtn" aria-label={`Add activity for ${r.name}`} onClick={() => setModal({ row: r })}><Icon name="plus" size={16} /></button>}</div>
        </div>)}
      </div>}
      {modal && <ActivityModal activity={modal.activity} defaults={modal.row ? (who === 'person' ? { contactId: modal.row.id, organizationId: modal.row.organizationId ?? null } : { organizationId: modal.row.id }) : undefined}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); setTick((n) => n + 1); }} />}
    </>
  );
}
