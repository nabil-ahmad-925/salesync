'use client';
import { useEffect, useMemo, useState } from 'react';
import { get, type Page } from '@/lib/api/client';
import { Button, Empty, ErrorBox, Loading, Updating, initials } from './ui';
import { Pager } from './Pager';
import { useFetch } from '@/lib/hooks';
import { usePages } from '@/lib/paging';
import { useMe } from './AppShell';
import { useRef_ } from './Ref';
import { Icon, type IconName } from './icons';
import { ActivityModal } from './ActivityModal';
import { getAll } from './deals/names';
import { dayText, localDay } from '@/lib/dates';
import type { Activity } from '@shared/types/activity';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';
import type { Deal } from '@shared/types/deal';
import type { Note } from '@shared/types/note';
import type { EmailThread } from '@shared/types/email';

type Who = 'person' | 'organization';
const CHIPS: [string, string, IconName][] = [['deals', 'Deals', 'deals'], ['emails', 'Emails', 'mail'], ['notes', 'Notes', 'note'], ['call', 'Call', 'phone'], ['meeting', 'Meeting', 'meeting'], ['task', 'Task', 'clock'], ['deadline', 'Deadline', 'flag'], ['email', 'Email', 'inboxTray']];
const ICONS: Record<string, IconName> = { ...Object.fromEntries(CHIPS.map(([k, , i]) => [k, i])), lunch: 'lunch' };
const ymd = localDay;
interface Mark { key: string; who: string; day: string; type: string; title: string; href?: string; activity?: Activity; state?: 'done' | 'over' }
type Row = (Contact | Organization) & { organizationId?: string | null };

/** Notes are listed per record, so the ones on this page are asked for a few at a time. */
async function notesOf(key: 'contactId' | 'organizationId', ids: string[]) {
  const out: { note: Note; id: string }[] = [];
  for (let i = 0; i < ids.length; i += 5) out.push(...(await Promise.all(ids.slice(i, i + 5).map((id) => get<Page<Note>>('/notes', { [key]: id, limit: 100 }).then((n) => n.items.map((note) => ({ note, id }))).catch(() => [])))).flat());
  return out;
}

export function ContactsTimeline({ onAdd }: { onAdd?: (who: Who) => void }) {
  const { can, me } = useMe(); const { users } = useRef_();
  const [who, setWho] = useState<Who>(can('contacts:read') ? 'person' : 'organization'); const [back, setBack] = useState(3); const [owner, setOwner] = useState(''); const [on, setOn] = useState<string[]>([]);
  const [modal, setModal] = useState<{ activity?: Activity; row?: Row } | null>(null); const [tick, setTick] = useState(0);

  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - back + 1, 1); const end = new Date(now.getFullYear(), now.getMonth() + 2, 0);
  const months = Array.from({ length: back + 1 }, (_, i) => new Date(start.getFullYear(), start.getMonth() + i, 1));
  const from = ymd(start); const to = ymd(end); const today = ymd(now);
  const at = (day: string) => `${Math.min(99, Math.max(0, ((Date.parse(day) - Date.parse(from)) / (Date.parse(to) - Date.parse(from) + 86_400_000)) * 100))}%`;

  const list = usePages<Row & { kind: Who }>(async (cursor, limit) => { const p = await get<Page<Row>>(who === 'person' ? '/contacts' : '/organizations', { ownerId: owner || undefined, cursor, limit }); return { ...p, items: p.items.map((r) => ({ ...r, kind: who })) }; }, [who, owner]);
  const rows = list.items[0] && list.items[0].kind !== who ? [] : list.items; const waiting = list.loading && !rows.length;
  useEffect(() => { if (tick) void list.reload(); }, [tick]);
  // What the marks are made of is read once for the period, not again for every page.
  const around = useFetch(async () => {
    const none = { items: [] as never[], more: false };
    const [organizations, acts, deals, mails, persons] = await Promise.all([
      can('organizations:read') ? getAll<Organization>('/organizations') : none, can('activities:read') ? getAll<Activity>('/activities', { from, to }) : none,
      can('deals:read') ? getAll<Deal>('/deals') : none, can('inbox:own') ? getAll<EmailThread>('/inbox/threads').catch(() => none) : none,
      can('contacts:read') ? getAll<Contact>('/contacts').catch(() => none) : none,
    ]);
    const byOrg: Record<string, string[]> = {};
    for (const p of persons.items) if (p.organizationId) (byOrg[p.organizationId] ??= []).push(p.name);
    return {
      acts: acts.items, deals: deals.items, mails: mails.items, orgs: Object.fromEntries(organizations.items.map((o) => [o.id, o.name])), partial: acts.more || deals.more || mails.more,
      linked: Object.fromEntries(Object.entries(byOrg).map(([id, n]) => [id, n.length > 1 ? `${n[0]} +${n.length - 1}` : n[0]!])),
    };
  }, [from, to, tick]);
  const ids = rows.map((r) => r.id).join();
  const notes = useFetch(async () => (ids && can('notes:read') ? notesOf(who === 'person' ? 'contactId' : 'organizationId', ids.split(',')) : []), [ids, who, tick]);
  const marks = useMemo(() => {
    const link = (x: { contactId?: string | null; organizationId?: string | null }) => (who === 'person' ? x.contactId : x.organizationId); const all: Mark[] = [];
    for (const a of around.data?.acts ?? []) { const id = link(a); if (id) all.push({ key: a.id, who: id, day: a.dueDate, type: a.type, title: a.subject, activity: a, state: a.done ? 'done' : a.dueDate < today ? 'over' : undefined }); }
    for (const d of around.data?.deals ?? []) { const id = link(d); if (id) all.push({ key: d.id, who: id, day: localDay(new Date(d.createdAt)), type: 'deals', title: `Deal: ${d.title}`, href: `/deals/${d.id}/` }); }
    for (const t of around.data?.mails ?? []) for (const id of who === 'person' ? t.links.contactIds : t.links.organizationIds) all.push({ key: `${t.id}-${id}`, who: id, day: localDay(new Date(t.lastMessageAt)), type: 'emails', title: t.subject, href: '/inbox/' });
    for (const n of notes.data ?? []) all.push({ key: `${n.note.id}-${n.id}`, who: n.id, day: localDay(new Date(n.note.createdAt)), type: 'notes', title: n.note.contentText.slice(0, 80), href: `/${who === 'person' ? 'contacts' : 'organizations'}/${n.id}/` });
    return all.filter((m) => m.day >= from && m.day <= to);
  }, [around.data, notes.data, who, from, to, today]);
  const orgs = around.data?.orgs ?? {}; const linked = around.data?.linked ?? {};

  const noun = who === 'person' ? ['person', 'people'] : ['organization', 'organizations'];
  const toggle = (k: string) => setOn(on.includes(k) ? on.filter((x) => x !== k) : [...on, k]);
  return (
    <>
      <div className="bar">
        <div className="seg" role="group" aria-label="Show">{([['person', 'contact', 'People'], ['organization', 'org', 'Organizations']] as const).filter(([v]) => can(v === 'person' ? 'contacts:read' : 'organizations:read')).map(([v, icon, l]) =>
          <button key={v} className={who === v ? 'on' : ''} aria-label={l} title={l} aria-pressed={who === v} onClick={() => setWho(v)}><Icon name={icon} /></button>)}</div>
        {onAdd && can(who === 'person' ? 'contacts:create' : 'organizations:create') && <Button variant="primary" onClick={() => onAdd(who)}><Icon name="plus" size={16} /> {who === 'person' ? 'Person' : 'Organization'}</Button>}
        <div className="grow" />
        <span className="count"><b>{waiting ? '–' : list.seen}{list.more ? '+' : ''} {list.seen === 1 && !list.more ? noun[0] : noun[1]}</b></span>
        <select aria-label="Period" value={back} onChange={(e) => setBack(Number(e.target.value))}>{[1, 3, 6, 12].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'month' : 'months'} back</option>)}</select>
        <select aria-label="Owner" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Everyone</option><option value={me.user.id}>{me.user.name}</option>{users.filter((u) => u.id !== me.user.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      </div>
      <div className="tlchips" role="group" aria-label="Show on the timeline">
        <button className={on.length === 0 ? 'on' : ''} aria-pressed={on.length === 0} onClick={() => setOn([])}>All</button>
        {CHIPS.map(([k, l, icon]) => <button key={k} className={on.includes(k) ? 'on' : ''} aria-pressed={on.includes(k)} onClick={() => toggle(k)}><Icon name={icon} size={14} /> {l}</button>)}
      </div>
      <ErrorBox error={list.error ?? around.error} />
      {around.data?.partial && <p className="muted">There is a lot of activity in this period, so some of it may be missing here. Pick a shorter period, or open a record to see all of it.</p>}
      {waiting ? <Loading /> : rows.length === 0 ? !list.error && <Empty>No {noun[1]} to show.</Empty> : <Updating on={list.loading || around.loading || notes.loading}><div className="ctl">
        <div className="ctl-row head"><div className="ctl-name">{noun[1]}</div><div className="ctl-track">{months.map((m) => <span key={ymd(m)} className="ctl-month">{m.toLocaleDateString(undefined, { month: 'long' })}</span>)}
          <span className="ctl-today label" style={{ left: at(today) }}>Today</span></div><div className="ctl-add" /></div>
        {rows.map((r) => <div key={r.id} className="ctl-row">
          <div className="ctl-name"><span className="avatar" aria-hidden="true">{initials(r.name)}</span><div><a href={`/${who === 'person' ? 'contacts' : 'organizations'}/${r.id}/`}>{r.name}</a>
            {r.organizationId && <div className="muted"><Icon name="org" size={12} /> {orgs[r.organizationId]}</div>}
            {who === 'organization' && linked[r.id] && <div className="muted"><Icon name="contact" size={12} /> {linked[r.id]}</div>}</div></div>
          <div className="ctl-track"><span className="ctl-line" /><span className="ctl-today" style={{ left: at(today) }} />
            {marks.filter((m) => m.who === r.id && (on.length === 0 || on.includes(m.type))).map((m) => {
              const body = <Icon name={ICONS[m.type] ?? 'activities'} size={13} />; const title = `${m.title} · ${dayText(m.day)}${m.state === 'done' ? ' · done' : m.state === 'over' ? ' · overdue' : ''}`;
              return m.activity ? <button key={m.key} className={`ctl-mark ${m.state ?? ''}`} style={{ left: at(m.day) }} title={title} aria-label={title} onClick={() => setModal({ activity: m.activity })}>{body}</button>
                : <a key={m.key} className="ctl-mark" style={{ left: at(m.day) }} title={title} aria-label={title} href={m.href}>{body}</a>;
            })}</div>
          <div className="ctl-add">{can('activities:create') && <button className="tbtn" aria-label={`Add activity for ${r.name}`} onClick={() => setModal({ row: r })}><Icon name="plus" size={16} /></button>}</div>
        </div>)}
      </div></Updating>}
      <Pager {...list.pager} />
      {modal && <ActivityModal activity={modal.activity} defaults={modal.row ? (who === 'person' ? { contactId: modal.row.id, organizationId: modal.row.organizationId ?? null } : { organizationId: modal.row.id }) : undefined}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); setTick((n) => n + 1); }} />}
    </>
  );
}
