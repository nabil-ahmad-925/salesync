'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { useMe } from './AppShell';
import { useRef_ } from './Ref';
import { useAccounts } from './Accounts';
import { ErrorBox } from './ui';
import { Icon } from './icons';
import {
  CALENDAR_TYPES, Drop, LinkPicker, PRIORITIES, PriorityBadge, TYPES, TYPE_ICON, TYPE_LABEL, canDelete, canModify, clock, endOf, fromMin, iso, lanes, linked, parseDay, toMin,
  type ActType, type LinkKind, type Priority, type Ref,
} from './ActivityKit';
import type { Activity } from '@shared/types/activity';

export interface ActivityDefaults { type?: ActType; dueDate?: string; dueTime?: string | null; durationMinutes?: number | null; ownerId?: string; dealId?: string | null; leadId?: string | null; contactId?: string | null; organizationId?: string | null }

const HOUR = 40; // pixels per hour in the day panel
const dayNum = (s: string) => { const [y, m, d] = s.split('-').map(Number) as [number, number, number]; return Date.UTC(y, m - 1, d) / 86_400_000; };
const isUrl = (s: string) => { try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };

/** "Schedule an activity": the one window for adding, viewing, editing, completing and deleting an activity. */
export function ActivityModal({ activity, defaults, onClose, onSaved }: { activity?: Activity; defaults?: ActivityDefaults; onClose: () => void; onSaved: () => void }) {
  const { me, can } = useMe(); const { users } = useRef_(); const { data: accts } = useAccounts();
  // A snapshot: a list reloading behind the window must not reset what is being typed.
  const [src] = useState(activity); const [dflt] = useState(defaults);
  const editable = src ? can('activities:update') && canModify(src, me.user.id, can) : can('activities:create');
  const deletable = !!src && canDelete(src, me.user.id, can);
  const init = useMemo(() => {
    const date = src?.dueDate ?? dflt?.dueDate ?? iso(new Date()); const start = src?.dueTime ?? dflt?.dueTime ?? '';
    const end = endOf({ dueDate: date, dueTime: start || null, durationMinutes: src?.durationMinutes ?? dflt?.durationMinutes ?? null });
    return {
      type: (src?.type ?? dflt?.type ?? 'call') as ActType, subject: src?.subject ?? '', date, start, end: end?.time ?? '', endDate: end?.date ?? date,
      priority: (src?.priority ?? '') as Priority | '', location: src?.location ?? '', videoLink: src?.videoLink ?? '', note: src?.note ?? '',
      ownerId: src?.ownerId ?? dflt?.ownerId ?? me.user.id, guests: (src?.attendeeEmails ?? []).join(', '), calendarAccountId: src ? src.calendarAccountId ?? '' : null, done: src?.done ?? false,
    };
  }, [src, dflt, me.user.id]);
  const [d, setD] = useState(init);
  const set = (p: Partial<typeof d>) => setD((x) => ({ ...x, ...p }));
  const [deal, setDeal] = useState<Ref[]>([]); const [people, setPeople] = useState<Ref[]>([]); const [org, setOrg] = useState<Ref[]>([]);
  const [showLoc, setShowLoc] = useState(!!init.location); const [showVideo, setShowVideo] = useState(!!init.videoLink);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(); const [confirmDel, setConfirmDel] = useState(false);

  // Names for whatever the activity is already linked to.
  useEffect(() => {
    let live = true;
    const ids = src ?? dflt ?? {};
    const ref = async (kind: LinkKind, id: string): Promise<Ref> => ({ kind, id, name: (await linked(kind, id)).name });
    const dl = ids.dealId ? [ref('deals', ids.dealId)] : ids.leadId ? [ref('leads', ids.leadId)] : [];
    const pp = [ids.contactId, ...(src?.participantIds ?? [])].filter((x): x is string => !!x).map((id) => ref('contacts', id));
    const og = ids.organizationId ? [ref('organizations', ids.organizationId)] : [];
    void Promise.all([Promise.all(dl), Promise.all(pp), Promise.all(og)]).then(([a, b, c]) => { if (live) { setDeal(a); setPeople(b); setOrg(c); } });
    return () => { live = false; };
  }, [src, dflt]);

  // The backend invites the main email of every newly linked person, so say so beside the guests.
  const [emails, setEmails] = useState<{ name: string; email: string }[]>([]);
  useEffect(() => {
    let live = true; const had = [src?.contactId, ...(src?.participantIds ?? [])];
    void Promise.all(people.filter((p) => !had.includes(p.id)).map(async (p) => ({ name: p.name, email: (await linked('contacts', p.id)).email ?? '' }))).then((all) => { if (live) setEmails(all.filter((x) => x.email)); });
    return () => { live = false; };
  }, [people, src]);
  const typed = d.guests.split(/[,;\s]+/).map((g) => g.trim().toLowerCase());
  const autoGuests = emails.filter((x) => !typed.includes(x.email.toLowerCase()));

  // Picking a deal or lead fills in its person and organization, as the backend would.
  const pickDeal = async (v: Ref[]) => {
    setDeal(v);
    const r = v[0]; if (!r) return;
    try {
      const x = await get<{ contactId?: string | null; organizationId?: string | null }>(`/${r.kind}/${r.id}`);
      if (x.contactId && people.length === 0) setPeople([{ kind: 'contacts', id: x.contactId, name: (await linked('contacts', x.contactId)).name }]);
      if (x.organizationId && org.length === 0) setOrg([{ kind: 'organizations', id: x.organizationId, name: (await linked('organizations', x.organizationId)).name }]);
    } catch { /* the link itself still saves */ }
  };

  // Moving the start keeps the length; moving the date keeps the end on or after it.
  const length = d.start && d.end ? (dayNum(d.endDate) - dayNum(d.date)) * 1440 + toMin(d.end) - toMin(d.start) : null;
  const shift = (date: string, start: string) => {
    if (start && length && length > 0) { const e = endOf({ dueDate: date, dueTime: start, durationMinutes: length })!; set({ date, start, end: e.time, endDate: e.date }); }
    else set({ date, start, endDate: d.endDate < date ? date : d.endDate });
  };
  const problem = d.end && !d.start ? 'Add a start time before the end time.' : length !== null && length <= 0 ? 'The end must be after the start.'
    : showVideo && d.videoLink.trim() && !isUrl(d.videoLink.trim()) ? 'The video call link must start with http:// or https://' : null;

  const save = async () => {
    if (problem) { setError(new Error(problem)); return; }
    setBusy(true); setError(undefined);
    try {
      const link = deal[0];
      const body = {
        type: d.type, subject: d.subject.trim() || TYPE_LABEL[d.type], dueDate: d.date, dueTime: d.start || null, durationMinutes: length && length > 0 ? length : null,
        priority: d.priority || null, ownerId: d.ownerId, dealId: link?.kind === 'deals' ? link.id : null, leadId: link?.kind === 'leads' ? link.id : null,
        contactId: people[0]?.id ?? null, participantIds: people.slice(1).map((p) => p.id), organizationId: org[0]?.id ?? null,
        location: showLoc ? d.location.trim() || null : null, videoLink: showVideo ? d.videoLink.trim() || null : null, note: d.note.trim() || null,
        attendeeEmails: d.guests.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean),
        calendarAccountId: d.calendarAccountId === null ? undefined : d.calendarAccountId || null,
      };
      const saved = src ? await patch<Activity>(`/activities/${src.id}`, body) : await post<Activity>('/activities', body);
      if (d.done !== (src?.done ?? false)) await post(`/activities/${saved.id}/done`, { done: d.done });
      onSaved();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const remove = async () => { setBusy(true); try { await del(`/activities/${src!.id}`); onSaved(); } catch (e) { setError(e); setBusy(false); } };

  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const title = !src ? 'Schedule an activity' : editable ? 'Edit activity' : 'Activity';
  const others = users.filter((u) => u.id !== me.user.id);
  const calAccounts = accts?.calendarAccounts ?? [];
  // Until someone chooses, a new activity goes to its owner's own calendar, as the server decides it.
  const ownCalendar = calAccounts.find((c) => c.ownerId === d.ownerId && c.status !== 'disconnected');
  const calendarChoice = d.calendarAccountId ?? ownCalendar?.id ?? (d.ownerId === me.user.id ? '' : 'auto');
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal act-modal" role="dialog" aria-label={title}>
        <div className="am-main">
          <div className="am-head"><h2>{title}</h2><button className="tbtn" aria-label="Close" onClick={onClose}><Icon name="x" size={20} /></button></div>
          <fieldset className="am-body" disabled={!editable || busy}>
            <input className="am-subject" value={d.subject} placeholder={TYPE_LABEL[d.type]} aria-label="Subject" onChange={(e) => set({ subject: e.target.value })} autoFocus={!src} />
            <div className="am-types" role="radiogroup" aria-label="Activity type">
              {TYPES.map((t) => <button key={t} type="button" role="radio" aria-checked={d.type === t} className={d.type === t ? 'on' : ''} title={TYPE_LABEL[t]} aria-label={TYPE_LABEL[t]} onClick={() => set({ type: t })}><Icon name={TYPE_ICON[t]} size={18} /></button>)}
            </div>
            <div className="am-row"><Icon name="clock" size={20} className="ic" />
              <div className="am-when">
                <input type="date" aria-label="Start date" value={d.date} required onChange={(e) => e.target.value && shift(e.target.value, d.start)} />
                <input type="time" aria-label="Start time" value={d.start} onChange={(e) => shift(d.date, e.target.value)} />
                <span className="muted">–</span>
                <input type="time" aria-label="End time" value={d.end} onChange={(e) => set({ end: e.target.value })} />
                <input type="date" aria-label="End date" value={d.endDate} min={d.date} onChange={(e) => e.target.value && set({ endDate: e.target.value })} />
                {(d.start || d.end) && <button type="button" className="linkish" title="Make it an all-day activity" onClick={() => set({ start: '', end: '', endDate: d.date })}>No time</button>}
              </div></div>
            <div className="am-row"><Icon name="flag" size={20} className="ic" />
              <div><Drop trigger={(t) => <button type="button" className="btn" onClick={t} aria-label="Priority">{d.priority ? <PriorityBadge p={d.priority} /> : 'Priority'} <Icon name="chevronDown" size={14} /></button>} width={200}>
                {(close) => <>{[{ key: '' as const }, ...PRIORITIES].map((p) => <button type="button" key={p.key || 'none'} onClick={() => { set({ priority: p.key }); close(); }}>{p.key ? <PriorityBadge p={p.key} /> : 'None'}{d.priority === p.key && <Icon name="check" size={15} style={{ marginLeft: 'auto', color: 'var(--link)' }} />}</button>)}</>}
              </Drop></div></div>
            <div className="am-row"><Icon name="more" size={20} className="ic" />
              <div>
                {(!showLoc || !showVideo) && <div className="am-add">Add {!showLoc && <button type="button" className="linkish" onClick={() => setShowLoc(true)}>Location</button>}{!showLoc && !showVideo && ', '}{!showVideo && <button type="button" className="linkish" onClick={() => setShowVideo(true)}>Video call</button>}</div>}
                {showLoc && <div className="am-inline"><input value={d.location} placeholder="Location" aria-label="Location" onChange={(e) => set({ location: e.target.value })} autoFocus={!init.location} /><button type="button" className="tbtn" aria-label="Remove location" onClick={() => { setShowLoc(false); set({ location: '' }); }}><Icon name="x" size={15} /></button></div>}
                {showVideo && <div className="am-inline"><input value={d.videoLink} placeholder="Video call link (https://…)" aria-label="Video call link" onChange={(e) => set({ videoLink: e.target.value })} autoFocus={!init.videoLink} /><button type="button" className="tbtn" aria-label="Remove video call" onClick={() => { setShowVideo(false); set({ videoLink: '' }); }}><Icon name="x" size={15} /></button></div>}
              </div></div>
            <div className="am-row"><Icon name="note" size={20} className="ic" /><textarea className="am-note" value={d.note} placeholder="Notes are visible within Salesync, but not to event guests" aria-label="Note" onChange={(e) => set({ note: e.target.value })} /></div>
            <div className="am-row"><Icon name="contact" size={20} className="ic" />
              <div><select value={d.ownerId} aria-label="Assigned to" onChange={(e) => set({ ownerId: e.target.value })} style={{ minWidth: 220 }}>
                <option value={me.user.id}>{me.user.name} (You)</option>{others.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                {!users.some((u) => u.id === d.ownerId) && d.ownerId !== me.user.id && <option value={d.ownerId}>Deactivated user</option>}</select></div></div>
            <div className="am-row"><Icon name="link" size={20} className="ic" />
              <div className="am-links">
                <LinkPicker kinds={['deals', 'leads']} value={deal} onChange={(v) => void pickDeal(v)} placeholder="Deal or lead" icon="dollar" />
                <LinkPicker kinds={['contacts']} value={people} onChange={setPeople} placeholder="People" icon="contact" multi />
                <LinkPicker kinds={['organizations']} value={org} onChange={setOrg} placeholder="Organization" icon="org" />
              </div></div>
            {(CALENDAR_TYPES.includes(d.type) || calAccounts.length > 0 || src?.calendarSyncError) && <div className="am-row"><Icon name="meeting" size={20} className="ic" />
              <div className="am-links">
                {CALENDAR_TYPES.includes(d.type) && <input value={d.guests} placeholder="Guests: email addresses, separated by commas" aria-label="Guests" onChange={(e) => set({ guests: e.target.value })} />}
                {CALENDAR_TYPES.includes(d.type) && autoGuests.length > 0 && <div className="muted" style={{ fontSize: 12.5 }}>Also invited, as linked people: {autoGuests.map((x) => `${x.name} (${x.email})`).join(', ')}. When this is added to a calendar, they get an email invite.</div>}
                {calAccounts.length > 0 && <select value={calendarChoice} aria-label="Add to calendar" onChange={(e) => set({ calendarAccountId: e.target.value === 'auto' ? null : e.target.value })}>
                  {calendarChoice === 'auto' && <option value="auto">Their connected calendar, if any</option>}
                  <option value="">Only in Salesync</option>{calAccounts.map((c) => <option key={c.id} value={c.id}>Add to {c.address}</option>)}</select>}
                {src?.calendarSyncError && <div className="warn" style={{ fontSize: 12.5 }}><Icon name="warning" size={14} /> Calendar sync failed: {src.calendarSyncError}</div>}
              </div></div>}
          </fieldset>
          <ErrorBox error={error} />
          <div className="am-foot">
            {deletable && (confirmDel
              ? <span className="am-confirm">Delete this activity? <button className="btn danger sm" disabled={busy} onClick={() => void remove()}>Delete</button><button className="btn sm" onClick={() => setConfirmDel(false)}>Keep</button></span>
              : <button className="tbtn" aria-label="Delete activity" title="Delete activity" onClick={() => setConfirmDel(true)}><Icon name="trash" size={18} /></button>)}
            <div className="grow" />
            {editable && <label className="am-done"><input type="checkbox" checked={d.done} onChange={(e) => set({ done: e.target.checked })} /> Mark as done</label>}
            <button className="btn" onClick={onClose}>{editable ? 'Cancel' : 'Close'}</button>
            {editable && <button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? '…' : 'Save'}</button>}
          </div>
        </div>
        <DayPanel date={d.date} ownerId={d.ownerId} skipId={src?.id} draft={{ type: d.type, subject: d.subject || TYPE_LABEL[d.type], start: d.start, length: length && length > 0 ? length : null }}
          onPick={editable ? (date, start) => { const len = length && length > 0 ? length : 30; const e = endOf({ dueDate: date, dueTime: start, durationMinutes: len })!; set({ date, start, end: e.time, endDate: e.date }); } : undefined} />
      </div>
    </div>
  );
}

/** The right-hand day view: that person's other activities, with the one being edited drawn in blue. Click a free time to move it there. */
function DayPanel({ date, ownerId, skipId, draft, onPick }: { date: string; ownerId: string; skipId?: string; draft: { type: ActType; subject: string; start: string; length: number | null }; onPick?: (date: string, start: string) => void }) {
  const { me } = useMe();
  const [day, setDay] = useState(date); const [items, setItems] = useState<Activity[]>([]);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => setDay(date), [date]);
  useEffect(() => {
    let live = true;
    get<Page<Activity>>('/activities', { from: day, to: day, done: 'all', limit: 100, ...(ownerId === me.user.id ? { mine: true } : { ownerId }) })
      .then((r) => { if (live) setItems(r.items.filter((a) => a.id !== skipId)); }).catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [day, ownerId, skipId, me.user.id]);
  useEffect(() => { grid.current?.scrollTo({ top: Math.max(0, ((draft.start && day === date ? toMin(draft.start) : 8 * 60) / 60 - 1) * HOUR) }); }, [day, date, draft.start]);
  const mine = day === date;
  const timed = items.filter((a) => a.dueTime).map((a) => ({ start: toMin(a.dueTime!), end: toMin(a.dueTime!) + Math.max(a.durationMinutes ?? 30, 20), item: a as Activity | null }));
  if (mine && draft.start) timed.push({ start: toMin(draft.start), end: toMin(draft.start) + Math.max(draft.length ?? 30, 20), item: null });
  const placed = lanes(timed);
  const untimed = items.filter((a) => !a.dueTime);
  const label = parseDay(day).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const shiftDay = (n: number) => { const x = parseDay(day); x.setDate(x.getDate() + n); setDay(iso(x)); };
  return (
    <aside className="am-side" aria-label={`Schedule for ${label}`}>
      <div className="am-side-h"><b>{label}</b><div className="grow" />
        <button className="tbtn" aria-label="Previous day" onClick={() => shiftDay(-1)}><Icon name="chevronRight" size={16} style={{ transform: 'rotate(180deg)' }} /></button>
        <button className="tbtn" aria-label="Next day" onClick={() => shiftDay(1)}><Icon name="chevronRight" size={16} /></button></div>
      <div className="am-allday">
        {mine && !draft.start && <div className="am-ev draft"><Icon name={TYPE_ICON[draft.type]} size={14} />{draft.subject}</div>}
        {untimed.map((a) => <div key={a.id} className={`am-ev ${a.done ? 'done' : ''}`}><Icon name={TYPE_ICON[a.type as ActType]} size={14} />{a.subject}</div>)}
      </div>
      <div className="am-grid" ref={grid}>
        <div className="am-hours" style={{ height: 24 * HOUR }} onClick={onPick ? (e) => { const y = e.clientY - e.currentTarget.getBoundingClientRect().top; onPick(day, fromMin(Math.min(Math.floor(y / HOUR * 2) * 30, 23 * 60 + 30))); } : undefined}>
          {Array.from({ length: 24 }, (_, h) => <div key={h} className="am-hour" style={{ top: h * HOUR }}><span>{clock(fromMin(h * 60))}</span></div>)}
          {placed.map((p, i) => <div key={p.item?.id ?? 'draft'} className={`am-ev abs ${p.item ? (p.item.done ? 'done' : '') : 'draft'}`} onClick={(e) => e.stopPropagation()}
            style={{ top: p.start / 60 * HOUR, height: Math.max((p.end - p.start) / 60 * HOUR - 2, 18), left: `calc(52px + (100% - 56px) * ${p.lane / p.of})`, width: `calc((100% - 56px) / ${p.of} - 2px)`, zIndex: p.item ? 1 : 2 + i }}>
            <Icon name={TYPE_ICON[(p.item?.type ?? draft.type) as ActType]} size={13} />{p.item ? p.item.subject : draft.subject}</div>)}
        </div>
      </div>
    </aside>
  );
}
