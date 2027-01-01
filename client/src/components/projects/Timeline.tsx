'use client';
import { useEffect, useRef, useState } from 'react';
import { Drop, iso, parseDay } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { Loading } from '@/components/ui';
import { notifyError } from '@/lib/feedback';
import { all, daysBetween, isLate, shift, shortDay, taskLate, today, type Project, type Task } from './kit';

const ZOOM = { Week: 26, Month: 8, Quarter: 3 } as const;
type Zoom = keyof typeof ZOOM;
const SORTS = [['endDate', 'End date'], ['startDate', 'Start date'], ['title', 'Title']] as const;

export function Timeline({ projects, onOpen, onTask }: { projects: Project[]; onOpen: (p: Project) => void; onTask: (t: Task) => void }) {
  const [zoom, setZoom] = useState<Zoom>('Month'); const [sort, setSort] = useState<(typeof SORTS)[number][0]>('endDate'); const [asc, setAsc] = useState(true);
  const [open, setOpen] = useState<Record<string, Task[] | 'loading'>>({});
  const scroll = useRef<HTMLDivElement>(null);
  const px = ZOOM[zoom]; const now = today();
  const days = projects.flatMap((p) => [p.startDate, p.endDate]).filter((d): d is string => !!d);
  const lo = parseDay([...days, now].sort()[0]!); const hi = parseDay([...days, now].sort().at(-1)!);
  const from = iso(new Date(lo.getFullYear(), lo.getMonth() - 2, 1)); const to = iso(new Date(hi.getFullYear(), hi.getMonth() + 5, 0));
  const x = (d: string) => daysBetween(from, d) * px; const width = x(to) + px;
  const months: { key: string; date: Date }[] = [];
  for (let d = parseDay(from); iso(d) <= to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push({ key: iso(d), date: d });
  const centre = (d: string, smooth = true) => { const el = scroll.current; if (el) el.scrollTo({ left: x(d) - el.clientWidth / 3, behavior: smooth ? 'smooth' : 'auto' }); };
  useEffect(() => { centre(now, false); }, [zoom, from]);
  const step = (n: number) => scroll.current?.scrollBy({ left: n * px * (zoom === 'Week' ? 7 : zoom === 'Month' ? 30 : 91), behavior: 'smooth' });
  const toggle = (id: string) => {
    if (open[id]) { const { [id]: _gone, ...rest } = open; void _gone; setOpen(rest); return; }
    setOpen({ ...open, [id]: 'loading' });
    void all<Task>('/project-tasks', { projectId: id, status: 'all' }).then((t) => setOpen((o) => ({ ...o, [id]: t }))).catch((e) => { notifyError(e); setOpen(({ [id]: _gone, ...rest }) => { void _gone; return rest; }); });
  };
  const rows = [...projects].sort((a, b) => {
    const va = a[sort] ?? ''; const vb = b[sort] ?? '';
    if (!va || !vb) return va ? -1 : vb ? 1 : 0;
    return (asc ? 1 : -1) * va.localeCompare(vb);
  });
  const bar = (start: string | null, end: string | null) => {
    const s = start ?? end; const e = end ?? start; if (!s || !e) return null;
    return { left: x(s), width: Math.max((daysBetween(s, e) + 1) * px, 6) };
  };
  return (<>
    <div className="bar">
      <div className="seg navseg"><button aria-label="Earlier" onClick={() => step(-1)}><Icon name="chevronRight" size={16} style={{ transform: 'rotate(180deg)' }} /></button><button onClick={() => centre(now)}>Today</button><button aria-label="Later" onClick={() => step(1)}><Icon name="chevronRight" size={16} /></button></div>
      <Drop width={160} trigger={(t) => <button className="btn" onClick={t}>{zoom} <Icon name="chevronDown" size={14} /></button>}>
        {(close) => <>{(Object.keys(ZOOM) as Zoom[]).map((z) => <button key={z} onClick={() => { setZoom(z); close(); }}>{z}{z === zoom && <Icon name="check" size={15} />}</button>)}</>}
      </Drop>
      <div className="grow" />
      <span className="muted">Sort by:</span>
      <Drop align="right" width={170} trigger={(t) => <button className="btn" onClick={t}>{SORTS.find((s) => s[0] === sort)![1]} <Icon name="chevronDown" size={14} /></button>}>
        {(close) => <>{SORTS.map(([k, l]) => <button key={k} onClick={() => { setSort(k); close(); }}>{l}{k === sort && <Icon name="check" size={15} />}</button>)}</>}
      </Drop>
      <button className="btn icon" aria-label={asc ? 'Ascending' : 'Descending'} title={asc ? 'Ascending' : 'Descending'} onClick={() => setAsc(!asc)}><Icon name={asc ? 'arrowUp' : 'arrowDown'} size={16} /></button>
    </div>
    <div className="gantt" ref={scroll}>
      <div className="g-inner" style={{ width: width + 260 }}>
        <div className="g-row g-head"><div className="g-name">Project</div><div className="g-track" style={{ width }}>
          {months.map(({ key, date }) => <div key={key} className="g-month" style={{ left: x(key), width: new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate() * px }}>
            <small>{date.getMonth() % 3 === 0 || key === from ? `Q${Math.floor(date.getMonth() / 3) + 1} ${date.getFullYear()}` : ' '}</small>{date.toLocaleDateString(undefined, { month: 'short' })}</div>)}
          <div className="g-today mark" style={{ left: x(now) }} title={`Today, ${shortDay(now)}`} />
        </div></div>
        {rows.map((p) => { const b = bar(p.startDate, p.endDate); const tasks = open[p.id]; return <div key={p.id}>
          <div className="g-row"><div className="g-name"><button className="tbtn" aria-label={tasks ? 'Hide tasks' : 'Show tasks'} aria-expanded={!!tasks} onClick={() => toggle(p.id)}><Icon name={tasks ? 'chevronDown' : 'chevronRight'} size={15} /></button><button className="linkish plain" onClick={() => onOpen(p)}>{p.title}</button></div>
            <div className="g-track" style={{ width }}><div className="g-today" style={{ left: x(now) }} />
              {b ? <button className={`g-bar ${isLate(p) ? 'late' : ''}`} style={b} onClick={() => onOpen(p)} title={`${p.title}: ${p.startDate ? shortDay(p.startDate) : '?'} – ${p.endDate ? shortDay(p.endDate) : '?'}, ${p.progress.percent}% done`}><span style={{ width: `${p.progress.percent}%` }} /></button>
                : <span className="g-nodate" style={{ left: x(now) + 8 }}>No dates</span>}</div></div>
          {tasks === 'loading' && <div className="g-row sub"><div className="g-name"><Loading small label="Loading tasks…" /></div></div>}
          {Array.isArray(tasks) && tasks.length === 0 && <div className="g-row sub"><div className="g-name muted">No tasks</div></div>}
          {Array.isArray(tasks) && tasks.map((t) => { const tb = bar(t.startDate, t.dueDate); return <div className="g-row sub" key={t.id}>
            <div className="g-name"><button className={`linkish plain ${t.done ? 'struck' : ''}`} onClick={() => onTask(t)}>{t.subject}</button></div>
            <div className="g-track" style={{ width }}><div className="g-today" style={{ left: x(now) }} />{tb && <button className={`g-bar task ${t.done ? 'done' : taskLate(t) ? 'late' : ''}`} style={tb} onClick={() => onTask(t)} title={`${t.subject}: due ${shortDay(t.dueDate ?? shift(t.startDate!, 0))}`} />}</div></div>; })}
        </div>; })}
        {rows.length === 0 && <div className="empty">No projects to show.</div>}
      </div>
    </div>
  </>);
}
