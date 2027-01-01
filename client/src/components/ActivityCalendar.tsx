'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get, patch, post, type Page } from '@/lib/api/client';
import { useMe } from './AppShell';
import { ErrorBox, Loading, Spinner } from './ui';
import { Icon } from './icons';
import { TYPE_ICON, addDays, canModify, clock, fromMin, iso, lanes, weekStartOf, parseDay, toMin, type ActType } from './ActivityKit';
import type { ActivityDefaults } from './ActivityModal';
import type { Activity } from '@shared/types/activity';

export type CalMode = 'day' | 'week' | 'month';
const HOUR = 48;

export function rangeOf(mode: CalMode, anchor: string): { from: string; to: string; days: string[] } {
  const a = parseDay(anchor);
  if (mode === 'day') return { from: anchor, to: anchor, days: [anchor] };
  if (mode === 'week') { const m = weekStartOf(a); const days = Array.from({ length: 7 }, (_, i) => iso(addDays(m, i))); return { from: days[0]!, to: days[6]!, days }; }
  const start = weekStartOf(new Date(a.getFullYear(), a.getMonth(), 1)); const days = Array.from({ length: 42 }, (_, i) => iso(addDays(start, i)));
  return { from: days[0]!, to: days[41]!, days };
}
export function rangeLabel(mode: CalMode, anchor: string): string {
  const a = parseDay(anchor);
  if (mode === 'day') return a.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  if (mode === 'month') return a.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const { from, to } = rangeOf('week', anchor); const f = parseDay(from); const t = parseDay(to);
  return `${f.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(f.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) })} – ${t.toLocaleDateString(undefined, { ...(f.getMonth() !== t.getMonth() ? { month: 'short' } : {}), day: 'numeric', year: 'numeric' })}`;
}
export function shiftAnchor(mode: CalMode, anchor: string, n: number): string {
  const a = parseDay(anchor);
  if (mode === 'month') return iso(new Date(a.getFullYear(), a.getMonth() + n, 1));
  return iso(addDays(a, mode === 'week' ? 7 * n : n));
}

async function loadRange(from: string, to: string, owner: string, useCalendarRoute: boolean): Promise<Activity[]> {
  const out: Activity[] = []; let cursor: string | undefined; let pages = 0;
  do {
    const r = owner === 'me' && useCalendarRoute
      ? await get<Page<Activity>>('/calendar/events', { from, to, cursor })
      : await get<Page<Activity>>('/activities', { from, to, done: 'all', limit: 100, cursor, ...(owner === 'me' ? { mine: true } : owner === 'everyone' ? {} : { ownerId: owner }) });
    out.push(...r.items); cursor = r.nextCursor ?? undefined; pages++;
  } while (cursor && pages < 8);
  return out;
}

export function ActivityCalendar({ mode, anchor, owner, type, tick, onOpen, onNew, onDay }: {
  mode: CalMode; anchor: string; owner: string; type: string; tick: number;
  onOpen: (a: Activity) => void; onNew: (d: ActivityDefaults) => void; onDay: (date: string) => void;
}) {
  const { me, can } = useMe();
  const { from, to, days } = useMemo(() => rangeOf(mode, anchor), [mode, anchor]);
  const [items, setItems] = useState<Activity[]>([]); const [error, setError] = useState<unknown>(); const [loading, setLoading] = useState(true);
  const seq = useRef(0); const [changing, setChanging] = useState<string | null>(null);
  const load = useCallback(async () => {
    const mine = ++seq.current; setLoading(true);
    try { const got = await loadRange(from, to, owner, can('calendar:own')); if (mine === seq.current) { setItems(got); setError(undefined); } } catch (e) { if (mine === seq.current) setError(e); } finally { if (mine === seq.current) setLoading(false); }
  }, [from, to, owner, can]);
  useEffect(() => { void load(); }, [load, tick]);
  const shown = items.filter((a) => type === 'all' || a.type === type);
  const byDay = useMemo(() => { const m = new Map<string, Activity[]>(); for (const a of shown) m.set(a.dueDate, [...(m.get(a.dueDate) ?? []), a]); return m; }, [shown]);
  const movable = (a: Activity) => can('activities:update') && canModify(a, me.user.id, can);

  const change = async (a: Activity, p: Partial<Activity>, call: () => Promise<unknown>) => {
    const before = items; setChanging(a.id); setItems(items.map((x) => (x.id === a.id ? { ...x, ...p } : x)));
    try { await call(); setError(undefined); await load(); } catch (e) { setItems(before); setError(e); } finally { setChanging(null); }
  };
  const move = (a: Activity, dueDate: string, dueTime: string | null) => { if (a.dueDate !== dueDate || a.dueTime !== dueTime) void change(a, { dueDate, dueTime }, () => patch(`/activities/${a.id}`, { dueDate, dueTime })); };
  const toggle = (a: Activity) => void change(a, { done: !a.done }, () => post(`/activities/${a.id}/done`, { done: !a.done }));

  const drag = useRef<{ id: string; grab: number } | null>(null);
  const dragged = () => items.find((x) => x.id === drag.current?.id);
  const chip = (a: Activity, extra?: { style?: React.CSSProperties; cls?: string }) => (
    <div key={a.id} className={`cal-ev ${a.done ? 'done' : ''} ${extra?.cls ?? ''}`} style={extra?.style} title={`${a.subject}${a.dueTime ? ` · ${clock(a.dueTime)}` : ''}`}
      role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); onOpen(a); } }}
      draggable={movable(a) && !changing} onDragStart={(e) => { const r = e.currentTarget.getBoundingClientRect(); drag.current = { id: a.id, grab: (e.clientY - r.top) / HOUR * 60 }; e.dataTransfer.setData('text/plain', a.id); e.dataTransfer.effectAllowed = 'move'; }}
      onClick={(e) => { e.stopPropagation(); onOpen(a); }} onDoubleClick={(e) => e.stopPropagation()}>
      {changing === a.id ? <Spinner size={13} /> : <Icon name={TYPE_ICON[a.type as ActType]} size={14} />}<span className="t">{a.subject}</span>
      <button className={`done-dot sm ${a.done ? 'on' : ''}`} disabled={!movable(a) || !!changing} aria-label={`Mark ${a.subject} ${a.done ? 'not done' : 'done'}`} onClick={(e) => { e.stopPropagation(); toggle(a); }}>{a.done && <Icon name="check" size={11} />}</button>
    </div>
  );
  const accept = (e: React.DragEvent) => { if (drag.current) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } };

  return (<>
    <ErrorBox error={error} />
    <div className={`calwrap updating ${loading && !changing ? 'on' : ''}`} aria-busy={loading}>
    {mode === 'month'
      ? <MonthGrid anchor={anchor} days={days} byDay={byDay} chip={chip} accept={accept} onDay={onDay} onNew={onNew}
        onDrop={(day) => { const a = dragged(); drag.current = null; if (a) move(a, day, a.dueTime); }} />
      : <TimeGrid days={days} byDay={byDay} chip={chip} accept={accept} onNew={onNew} onDay={onDay}
        onDrop={(day, minute) => { const a = dragged(); const grab = drag.current?.grab ?? 0; drag.current = null; if (!a) return; if (minute === null) move(a, day, null); else move(a, day, fromMin(Math.min(Math.max(Math.round((minute - grab) / 15) * 15, 0), 23 * 60 + 45))); }} />}
    </div>
    {loading && !changing && <div className="calload"><Loading small label="Loading activities…" /></div>}
    <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>Click a free time to add an activity there. Drag an activity to move it. Meetings, calls and lunches added to a connected Google or Microsoft calendar sync about every 5 minutes.</p>
  </>);
}

type Chip = (a: Activity, extra?: { style?: React.CSSProperties; cls?: string }) => React.ReactNode;

function TimeGrid({ days, byDay, chip, accept, onDrop, onNew, onDay }: { days: string[]; byDay: Map<string, Activity[]>; chip: Chip; accept: (e: React.DragEvent) => void; onDrop: (day: string, minute: number | null) => void; onNew: (d: ActivityDefaults) => void; onDay: (d: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  // Tick on each new minute (not every 60 s from page load), so the line and its label match the clock.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const tick = () => { const d = new Date(); setNow(d); t = setTimeout(tick, 60_000 - d.getSeconds() * 1000 - d.getMilliseconds() + 50); };
    tick();
    return () => clearTimeout(t);
  }, []);
  const today = iso(now); const nowMin = now.getHours() * 60 + now.getMinutes();
  useEffect(() => { scroller.current?.scrollTo({ top: Math.max(0, ((days.includes(today) ? nowMin : 8 * 60) / 60 - 1.5) * HOUR) }); }, [days]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = { gridTemplateColumns: `64px repeat(${days.length}, minmax(0, 1fr))` };
  const minuteAt = (e: React.MouseEvent | React.DragEvent) => (e.clientY - e.currentTarget.getBoundingClientRect().top) / HOUR * 60;
  return (
    <div className={`tg ${days.length === 1 ? 'one' : ''}`}>
      <div className="tg-head" style={cols}>
        <div className="tg-corner">{parseDay(days[0]!).toLocaleDateString(undefined, { month: 'short' }).toUpperCase()}</div>
        {days.map((d) => { const x = parseDay(d); return <button key={d} className={`tg-day ${d === today ? 'today' : ''}`} onClick={() => onDay(d)} title="Show this day">
          {x.toLocaleDateString(undefined, { weekday: 'short' })} <b>{x.getDate()}</b></button>; })}
      </div>
      <div className="tg-allday" style={cols}>
        <div className="tg-corner small">All day</div>
        {days.map((d) => <div key={d} className="tg-cell" onDragOver={accept} onDrop={(e) => { e.preventDefault(); onDrop(d, null); }} onClick={() => onNew({ dueDate: d })}>
          {(byDay.get(d) ?? []).filter((a) => !a.dueTime).map((a) => chip(a))}</div>)}
      </div>
      <div className="tg-scroll" ref={scroller}>
        <div className="tg-body" style={{ ...cols, height: 24 * HOUR }}>
          {days.includes(today) && <div className="tg-now" style={{ top: nowMin / 60 * HOUR }} aria-hidden="true" />}
          <div className="tg-times">{Array.from({ length: 23 }, (_, h) => (h + 1) * 60).filter((m) => !days.includes(today) || Math.abs(m - nowMin) > 15).map((m) => <span key={m} style={{ top: m / 60 * HOUR }}>{clock(fromMin(m))}</span>)}
            {days.includes(today) && <span className="now" style={{ top: nowMin / 60 * HOUR }}>{clock(fromMin(nowMin))}</span>}</div>
          {days.map((d) => {
            const placed = lanes((byDay.get(d) ?? []).filter((a) => a.dueTime).map((a) => ({ start: toMin(a.dueTime!), end: toMin(a.dueTime!) + Math.max(a.durationMinutes ?? 30, 20), item: a })));
            return <div key={d} className="tg-col" style={{ backgroundSize: `100% ${HOUR}px` }} onDragOver={accept} onDrop={(e) => { e.preventDefault(); onDrop(d, minuteAt(e)); }}
              onClick={(e) => { const m = Math.min(Math.floor(minuteAt(e) / 30) * 30, 23 * 60 + 30); onNew({ dueDate: d, dueTime: fromMin(m), durationMinutes: 30 }); }}>
              {placed.map((p) => chip(p.item, { cls: 'abs', style: { top: p.start / 60 * HOUR + 1, height: Math.max((p.end - p.start) / 60 * HOUR - 2, 20), left: `calc(${(p.lane / p.of) * 100}% + 2px)`, width: `calc(${100 / p.of}% - 4px)` } }))}
            </div>;
          })}
        </div>
      </div>
    </div>
  );
}

function MonthGrid({ anchor, days, byDay, chip, accept, onDrop, onDay, onNew }: { anchor: string; days: string[]; byDay: Map<string, Activity[]>; chip: Chip; accept: (e: React.DragEvent) => void; onDrop: (day: string) => void; onDay: (d: string) => void; onNew: (d: ActivityDefaults) => void }) {
  const month = parseDay(anchor).getMonth(); const today = iso(new Date());
  return (
    <div className="mg">
      {days.slice(0, 7).map((d) => <div key={d} className="mg-wd">{parseDay(d).toLocaleDateString(undefined, { weekday: 'short' })}</div>)}
      {days.map((d) => { const list = (byDay.get(d) ?? []).sort((a, b) => (a.dueTime ?? '').localeCompare(b.dueTime ?? ''));
        return <div key={d} className={`mg-cell ${parseDay(d).getMonth() === month ? '' : 'out'} ${d === today ? 'today' : ''}`} onDragOver={accept} onDrop={(e) => { e.preventDefault(); onDrop(d); }} onClick={() => onNew({ dueDate: d })}>
          <button className="mg-num" onClick={(e) => { e.stopPropagation(); onDay(d); }} title="Show this day">{parseDay(d).getDate()}</button>
          {list.slice(0, 4).map((a) => chip(a))}
          {list.length > 4 && <button className="mg-more" onClick={(e) => { e.stopPropagation(); onDay(d); }}>+{list.length - 4} more</button>}
        </div>; })}
    </div>
  );
}
