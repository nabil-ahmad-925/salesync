'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { get } from '@/lib/api/client';
import { Icon, type IconName } from './icons';
import type { Activity } from '@shared/types/activity';
import type { Permission } from '@shared/types/permissions';

// Shared by the Activities page, its calendar, the activity window and the record pages.
export const TYPES = ['call', 'meeting', 'task', 'deadline', 'email', 'lunch'] as const;
export type ActType = (typeof TYPES)[number];
export const TYPE_LABEL: Record<ActType, string> = { call: 'Call', meeting: 'Meeting', task: 'Task', deadline: 'Deadline', email: 'Email', lunch: 'Lunch' };
export const TYPE_ICON: Record<ActType, IconName> = { call: 'phone', meeting: 'meeting', task: 'clock', deadline: 'flag', email: 'mail', lunch: 'lunch' };
export type Priority = 'high' | 'medium' | 'low';
export const PRIORITIES: { key: Priority; label: string; cls: string; icon: IconName }[] = [
  { key: 'high', label: 'High', cls: 'prio high', icon: 'arrowUp' }, { key: 'medium', label: 'Medium', cls: 'prio medium', icon: 'clock' }, { key: 'low', label: 'Low', cls: 'prio low', icon: 'arrowDown' },
];
export const PriorityBadge = ({ p }: { p: Priority | null | undefined }) => {
  const x = PRIORITIES.find((y) => y.key === p);
  return x ? <span className={x.cls}><Icon name={x.icon} size={12} />{x.label.toUpperCase()}</span> : null;
};

// Dates and times. Activities keep a calendar date (YYYY-MM-DD), an optional HH:MM start and a length in minutes.
export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parseDay = (s: string) => { const [y, m, d] = s.split('-').map(Number) as [number, number, number]; return new Date(y, m - 1, d); };
export const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(d.getDate() + n); return x; };
/** The Sunday that starts the week of d (weeks run Sunday to Saturday, as in Pipedrive). */
export const weekStartOf = (d: Date) => addDays(d, -d.getDay());
export const toMin = (t: string) => { const [h, m] = t.split(':').map(Number) as [number, number]; return h * 60 + m; };
export const fromMin = (n: number) => `${String(Math.floor(n / 60) % 24).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
export const clock = (t: string) => { const [h, m] = t.split(':').map(Number) as [number, number]; return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
export const dayLabel = (s: string) => parseDay(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
/** Where an activity ends: its start plus its length, which can run past midnight. */
export function endOf(a: Pick<Activity, 'dueDate' | 'dueTime' | 'durationMinutes'>): { date: string; time: string } | null {
  if (!a.dueTime || !a.durationMinutes) return null;
  const total = toMin(a.dueTime) + a.durationMinutes;
  return { date: iso(addDays(parseDay(a.dueDate), Math.floor(total / 1440))), time: fromMin(total % 1440) };
}
export const durationLabel = (m: number | null | undefined) => (!m ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);

/** Who may change an activity: the backend lets its owner, and anyone allowed to delete any activity (admins, managers). */
export const canModify = (a: Pick<Activity, 'ownerId'>, meId: string, can: (p: Permission) => boolean) => a.ownerId === meId || can('activities:delete');
export const canDelete = (a: Pick<Activity, 'ownerId'>, meId: string, can: (p: Permission) => boolean) => can('activities:delete') || (a.ownerId === meId && can('activities:delete_own'));

// Names of linked records, fetched once per id and shared by every screen.
export type LinkKind = 'deals' | 'leads' | 'contacts' | 'organizations';
export interface Linked { name: string; email?: string; phone?: string }
const linkCache = new Map<string, Promise<Linked>>();
type Point = { value: string; primary: boolean };
const primary = (xs?: Point[]) => xs?.find((x) => x.primary)?.value ?? xs?.[0]?.value;
export function linked(kind: LinkKind, id: string): Promise<Linked> {
  if (!linkCache.has(id)) linkCache.set(id, get<{ title?: string; name?: string; emails?: Point[]; phones?: Point[] }>(`/${kind}/${id}`)
    .then((r) => ({ name: r.title ?? r.name ?? '', email: primary(r.emails), phone: primary(r.phones) })).catch(() => ({ name: '' })));
  return linkCache.get(id)!;
}
export const forgetLinked = (id: string) => linkCache.delete(id);
/** Names (and a contact's main email and phone) for every record the given activities link to. */
export function useLinked(items: Activity[]) {
  const [names, setNames] = useState<Record<string, Linked>>({});
  useEffect(() => {
    const want: [LinkKind, string][] = [];
    for (const a of items) {
      if (a.dealId) want.push(['deals', a.dealId]); if (a.leadId) want.push(['leads', a.leadId]);
      if (a.contactId) want.push(['contacts', a.contactId]); if (a.organizationId) want.push(['organizations', a.organizationId]);
      for (const p of a.participantIds) want.push(['contacts', p]);
    }
    let live = true;
    void Promise.all(want.map(async ([k, id]) => [id, await linked(k, id)] as const)).then((pairs) => { if (live) setNames(Object.fromEntries(pairs)); });
    return () => { live = false; };
  }, [items]);
  return names;
}

/** A dropdown that stays open while you work in it, and closes on an outside click, Escape, or when its content calls close(). */
export function Drop({ trigger, children, align = 'left', width }: { trigger: (toggle: () => void, open: boolean) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; width?: number }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, [open]);
  return <div style={{ position: 'relative' }} ref={ref}>{trigger(() => setOpen(!open), open)}
    {open && <div className="menu drop" style={{ ...(align === 'left' ? { left: 0, right: 'auto' } : {}), ...(width ? { width } : {}) }}>{children(() => setOpen(false))}</div>}</div>;
}

// Search for a deal, lead, person or organization to link. Uses the app-wide search (needs contacts:read).
export interface Ref { kind: LinkKind; id: string; name: string }
const KIND_ICON: Record<LinkKind, IconName> = { deals: 'dollar', leads: 'leads', contacts: 'contact', organizations: 'org' };
export function LinkPicker({ kinds, value, onChange, placeholder, icon, multi, autoFocus }: { kinds: LinkKind[]; value: Ref[]; onChange: (v: Ref[]) => void; placeholder: string; icon: IconName; multi?: boolean; autoFocus?: boolean }) {
  const [q, setQ] = useState(''); const [opts, setOpts] = useState<Ref[]>([]); const [open, setOpen] = useState(false); const [err, setErr] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setOpts([]); return; }
    const t = setTimeout(() => {
      get<{ contacts: { id: string; name: string }[]; organizations: { id: string; name: string }[]; leads: { id: string; title: string }[]; deals: { id: string; title: string }[] }>('/search', { q: q.trim() })
        .then((r) => { setErr(false); setOpts([
          ...(kinds.includes('deals') ? r.deals.map((x) => ({ kind: 'deals' as const, id: x.id, name: x.title })) : []),
          ...(kinds.includes('leads') ? r.leads.map((x) => ({ kind: 'leads' as const, id: x.id, name: x.title })) : []),
          ...(kinds.includes('contacts') ? r.contacts.map((x) => ({ kind: 'contacts' as const, id: x.id, name: x.name })) : []),
          ...(kinds.includes('organizations') ? r.organizations.map((x) => ({ kind: 'organizations' as const, id: x.id, name: x.name })) : []),
        ].filter((o) => !value.some((v) => v.id === o.id))); })
        .catch(() => { setErr(true); setOpts([]); });
    }, 220);
    return () => clearTimeout(t);
  }, [q, kinds, value]);
  const full = !multi && value.length > 0;
  return (
    <div className="linkpick" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <Icon name={icon} size={16} className="lp-icon" />
      {value.map((v) => <span key={v.id} className="lp-chip">{kinds.length > 1 && <Icon name={KIND_ICON[v.kind]} size={13} />}{v.name || '…'}<button type="button" aria-label={`Remove ${v.name}`} onClick={() => onChange(value.filter((x) => x.id !== v.id))}><Icon name="x" size={12} /></button></span>)}
      {!full && <input value={q} placeholder={value.length ? '' : placeholder} aria-label={placeholder} autoFocus={autoFocus} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} />}
      {open && !full && q.trim().length >= 2 && <div className="lp-menu" role="listbox">
        {opts.map((o) => <button type="button" key={o.id} role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(multi ? [...value, o] : [o]); setQ(''); setOpts([]); }}><Icon name={KIND_ICON[o.kind]} size={15} />{o.name}<span className="muted">{o.kind === 'deals' ? 'Deal' : o.kind === 'leads' ? 'Lead' : ''}</span></button>)}
        {opts.length === 0 && <div className="muted" style={{ padding: '8px 10px' }}>{err ? 'Search is not available for your role.' : 'No matches'}</div>}
      </div>}
    </div>
  );
}

/** Two months side by side: pick a start day, then an end day, then Apply. */
export function RangePicker({ from, to, onApply, onCancel }: { from: string; to: string; onApply: (from: string, to: string) => void; onCancel: () => void }) {
  const [a, setA] = useState(from); const [b, setB] = useState(to);
  const [first, setFirst] = useState(() => { const d = from ? parseDay(from) : new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const pick = (d: string) => { if (!a || b || d < a) { setA(d); setB(''); } else setB(d); };
  const month = (m: Date) => {
    const lead = m.getDay(); const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(); const today = iso(new Date());
    return <div className="rp-month"><div className="rp-title">{m.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</div>
      <div className="rp-grid">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w) => <span key={w} className="rp-wd">{w}</span>)}
        {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
        {Array.from({ length: days }, (_, i) => { const d = iso(new Date(m.getFullYear(), m.getMonth(), i + 1)); const end = b || a; const inside = a && d >= a && d <= end;
          return <button type="button" key={d} className={`rp-day ${inside ? 'in' : ''} ${d === a || d === b ? 'edge' : ''} ${d === today ? 'today' : ''}`} onClick={() => pick(d)}>{i + 1}</button>; })}</div></div>;
  };
  return <div className="rangepick">
    <div className="rp-nav"><button type="button" className="tbtn" aria-label="Earlier months" onClick={() => setFirst(new Date(first.getFullYear(), first.getMonth() - 1, 1))}><Icon name="chevronRight" size={16} style={{ transform: 'rotate(180deg)' }} /></button>
      <div className="grow" /><button type="button" className="tbtn" aria-label="Later months" onClick={() => setFirst(new Date(first.getFullYear(), first.getMonth() + 1, 1))}><Icon name="chevronRight" size={16} /></button></div>
    <div className="rp-months">{month(first)}{month(new Date(first.getFullYear(), first.getMonth() + 1, 1))}</div>
    <div className="actions" style={{ marginTop: 8 }}><span className="muted grow" style={{ fontSize: 12.5 }}>{a ? `${dayLabel(a)} – ${b ? dayLabel(b) : '…'}` : 'Pick the first day'}</span>
      <button type="button" className="btn" onClick={onCancel}>Cancel</button><button type="button" className="btn primary" disabled={!a} onClick={() => onApply(a, b || a)}>Apply</button></div>
  </div>;
}

export const CALENDAR_TYPES: ActType[] = ['meeting', 'call', 'lunch'];

/** Side-by-side placement for activities that overlap in a day column: each gets a lane and the lane count of its group. */
export function lanes<T>(items: { start: number; end: number; item: T }[]): { start: number; end: number; item: T; lane: number; of: number }[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: { start: number; end: number; item: T; lane: number; of: number }[] = [];
  let group: typeof out = []; let groupEnd = -1;
  const close = () => { const n = Math.max(1, ...group.map((g) => g.lane + 1)); for (const g of group) g.of = n; group = []; };
  for (const it of sorted) {
    if (it.start >= groupEnd) { close(); groupEnd = -1; }
    const used = new Set(group.filter((g) => g.end > it.start).map((g) => g.lane));
    let lane = 0; while (used.has(lane)) lane++;
    const placed = { ...it, lane, of: 1 }; group.push(placed); out.push(placed); groupEnd = Math.max(groupEnd, it.end);
  }
  close();
  return out;
}
