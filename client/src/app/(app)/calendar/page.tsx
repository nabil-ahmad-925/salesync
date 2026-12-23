'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { get, post, type Page } from '@/lib/api/client';
import { Button, ErrorBox, Field, Modal, Empty, dateOnly, useAction } from '@/components/ui';
import { Pop, useCrumbs, useMe } from '@/components/AppShell';
import { Icon, type IconName } from '@/components/icons';
import { useRef_ } from '@/components/Ref';
import { ConnectedAccounts, useAccounts } from '@/components/Accounts';
import type { Activity } from '@shared/types/activity';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ICON: Record<string, IconName> = { call: 'phone', meeting: 'meeting', task: 'clock', deadline: 'flag', email: 'mail', lunch: 'lunch' };
const COLOR: Record<string, string> = { call: '#b42318', meeting: '#1f7a3a', task: '#6a4fd0', deadline: '#1c5fd3', email: '#1c5fd3', lunch: '#b25e09' };
type Period = 'todo' | 'overdue' | 'today' | 'tomorrow' | 'week' | 'nextweek' | 'custom';
const PERIODS: [Exclude<Period, 'custom'>, string][] = [['todo', 'To do'], ['overdue', 'Overdue'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', 'This week'], ['nextweek', 'Next week']];
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(d.getDate() + n); return x; };
const range = (p: Period, custom: { from: string; to: string }): { from?: string; to?: string } => {
  const t = new Date(); const today = iso(t); const monday = addDays(t, -((t.getDay() + 6) % 7));
  if (p === 'overdue') return { to: iso(addDays(t, -1)) };
  if (p === 'today') return { from: today, to: today };
  if (p === 'tomorrow') { const d = iso(addDays(t, 1)); return { from: d, to: d }; }
  if (p === 'week') return { from: iso(monday), to: iso(addDays(monday, 6)) };
  if (p === 'nextweek') return { from: iso(addDays(monday, 7)), to: iso(addDays(monday, 13)) };
  if (p === 'custom') return { from: custom.from || undefined, to: custom.to || undefined };
  return {};
};

                                                                                                                    
const nameCache = new Map<string, Promise<string>>();
function useLinkedNames(items: Activity[]) {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    const want: [string, string][] = [];
    for (const a of items) { if (a.dealId) want.push(['deals', a.dealId]); if (a.contactId) want.push(['contacts', a.contactId]); if (a.organizationId) want.push(['organizations', a.organizationId]); if (a.leadId) want.push(['leads', a.leadId]); }
    let live = true;
    void Promise.all(want.map(async ([kind, id]) => {
      if (!nameCache.has(id)) nameCache.set(id, get<{ title?: string; name?: string }>(`/${kind}/${id}`).then((r) => r.title ?? r.name ?? '').catch(() => ''));
      return [id, await nameCache.get(id)!] as const;
    })).then((pairs) => { if (live) setNames(Object.fromEntries(pairs)); });
    return () => { live = false; };
  }, [items]);
  return names;
}

export default function ActivitiesPage() {
  const { can } = useMe(); const { users } = useRef_(); useCrumbs('Activities');
  const [view, setView] = useState<'list' | 'calendar'>('list'); const [form, setForm] = useState<string | null>(null); const [showAccts, setShowAccts] = useState(false); const [bannerOff, setBannerOff] = useState(false);
  const [mine, setMine] = useState(true); const [showDone, setShowDone] = useState(false); const [count, setCount] = useState(0); const [tick, setTick] = useState(0);
  const { data: accts } = useAccounts();
  useEffect(() => { if (new URLSearchParams(window.location.search).get('new')) setForm(iso(new Date())); setBannerOff(localStorage.getItem('acts.banner') === 'off'); }, []);
  return (
    <>
      {accts && accts.calendarAccounts.length === 0 && !bannerOff && !showAccts && can('calendar:own') && <div className="banner big">
        <span className="art"><Icon name="activities" size={34} /><span className="sync"><Icon name="sync" size={14} /></span></span>
        <div className="grow"><b>Set up calendar sync to never miss an important event.</b><div>Enable calendar sync to keep your Google or Microsoft calendar and Salesync in step.</div></div>
        <Button onClick={() => setShowAccts(true)}>Open calendar sync</Button>
        <button className="close" aria-label="Dismiss" onClick={() => { setBannerOff(true); localStorage.setItem('acts.banner', 'off'); }}><Icon name="x" size={18} /></button></div>}
      {showAccts && <div className="card" style={{ marginBottom: 12 }}><div className="fhead" style={{ marginBottom: 8 }}><b className="grow">Calendar sync</b><button className="tbtn" aria-label="Close" onClick={() => setShowAccts(false)}><Icon name="x" size={16} /></button></div><ConnectedAccounts kinds={['calendar']} /></div>}
      <div className="bar">
        <div className="seg" role="group" aria-label="View"><button className={view === 'list' ? 'on' : ''} aria-label="List view" onClick={() => setView('list')}><Icon name="list" /></button><button className={view === 'calendar' ? 'on' : ''} aria-label="Calendar view" onClick={() => setView('calendar')}><Icon name="activities" /></button></div>
        {can('activities:write') && <div className="split green"><Button variant="primary" onClick={() => setForm(iso(new Date()))}><Icon name="plus" size={16} /> Activity</Button>
          <Pop trigger={(t) => <Button variant="primary" aria-label="More add options" onClick={t}><Icon name="chevronDown" size={14} /></Button>}>
            <button onClick={() => setForm(iso(new Date()))}><Icon name="plus" size={16} /> Add activity</button>
            <button onClick={() => setShowAccts(true)}><Icon name="sync" size={16} /> Calendar sync settings</button>
          </Pop></div>}
        <div className="grow" />
        {view === 'list' && <span className="count"><button className="tbtn" style={{ padding: 2 }} onClick={() => setTick(tick + 1)} aria-label="Refresh"><Icon name="refresh" size={17} /></button><b style={{ fontWeight: 600 }}>{count} activit{count === 1 ? 'y' : 'ies'}</b><span className="muted" title="Activities matching the type, period and filter"><Icon name="info" size={17} /></span></span>}
        <Pop trigger={(t) => <button className={`btn ${!mine || showDone ? 'on' : ''}`} onClick={t}><Icon name="filter" size={16} /> Filter <Icon name="chevronDown" size={14} /></button>}>
          <div style={{ padding: 8, display: 'grid', gap: 10, width: 230 }} onClick={(e) => e.stopPropagation()}>
            <label style={{ display: 'flex', gap: 8 }}><input type="radio" checked={mine} onChange={() => setMine(true)} /> My activities</label>
            <label style={{ display: 'flex', gap: 8 }}><input type="radio" checked={!mine} onChange={() => setMine(false)} /> Everyone&apos;s activities</label>
            <hr style={{ width: '100%' }} />
            <label style={{ display: 'flex', gap: 8 }}><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done activities</label>
          </div>
        </Pop>
        <Pop trigger={(t) => <button className="btn icon" aria-label="More" onClick={t}><Icon name="more" size={16} /></button>}>
          <button onClick={() => setShowAccts(true)}><Icon name="sync" size={16} /> Calendar sync settings</button>
          <button onClick={() => setView(view === 'list' ? 'calendar' : 'list')}><Icon name={view === 'list' ? 'activities' : 'list'} size={16} /> {view === 'list' ? 'Show calendar' : 'Show list'}</button>
        </Pop>
      </div>
      {view === 'list' ? <ListView users={users} mine={mine} showDone={showDone} onCount={setCount} tick={tick} /> : <MonthView onNew={(d) => setForm(d)} />}
      {form && <ActivityForm date={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); setTick((n) => n + 1); }} />}
    </>
  );
}

function ListView({ users, mine, showDone, onCount, tick }: { users: { id: string; name: string }[]; mine: boolean; showDone: boolean; onCount: (n: number) => void; tick: number }) {
  const { can } = useMe();
  const [type, setType] = useState('all'); const [period, setPeriod] = useState<Period>('todo'); const [custom, setCustom] = useState({ from: '', to: '' });
  const [items, setItems] = useState<Activity[]>([]); const [error, setError] = useState<unknown>(); const [loading, setLoading] = useState(true); const [sel, setSel] = useState<Set<string>>(new Set());
  const load = useCallback(async () => {
    setLoading(true);
    try { const r = await get<Page<Activity>>('/activities', { ...range(period, custom), done: showDone ? undefined : 'false', mine: mine || undefined, limit: 100 }); setItems(r.items); setError(undefined); } catch (e) { setError(e); } finally { setLoading(false); }
  }, [period, custom, mine, showDone, tick]);                                                   
  useEffect(() => { void load(); }, [load]);
  const names = useLinkedNames(items);
  const today = iso(new Date());
  const shown = items.filter((a) => type === 'all' || a.type === type).sort((a, b) => `${a.dueDate} ${a.dueTime ?? ''}`.localeCompare(`${b.dueDate} ${b.dueTime ?? ''}`));
  useEffect(() => { onCount(shown.length); }, [shown.length, onCount]);
  const toggle = async (a: Activity) => { try { await post(`/activities/${a.id}/done`, { done: !a.done }); await load(); } catch (e) { setError(e); } };
  const all = shown.length > 0 && shown.every((a) => sel.has(a.id));
  return (
    <>
      <div className="bar" style={{ gap: 6 }}>
        <div className="tpills">
          <button className={`all ${type === 'all' ? 'on' : ''}`} onClick={() => setType('all')}>All</button><span className="sep" />
          {Object.keys(ICON).map((t) => <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(type === t ? 'all' : t)}><Icon name={ICON[t]!} size={15} />{t[0]!.toUpperCase() + t.slice(1)}</button>)}
        </div>
        <div className="grow" />
        <div className="periods">
          {PERIODS.map(([k, l]) => <button key={k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{l}</button>)}
          <Pop trigger={(t) => <button className={period === 'custom' ? 'on' : ''} onClick={t}>{period === 'custom' && (custom.from || custom.to) ? `${custom.from || '…'} – ${custom.to || '…'}` : 'Select period'} <Icon name="chevronDown" size={13} style={{ verticalAlign: -2 }} /></button>}>
            <div style={{ padding: 8, display: 'grid', gap: 8, width: 220 }} onClick={(e) => e.stopPropagation()}>
              <Field label="From"><input type="date" value={custom.from} onChange={(e) => { setCustom({ ...custom, from: e.target.value }); setPeriod('custom'); }} /></Field>
              <Field label="To"><input type="date" value={custom.to} onChange={(e) => { setCustom({ ...custom, to: e.target.value }); setPeriod('custom'); }} /></Field>
            </div>
          </Pop>
        </div>
      </div>
      <ErrorBox error={error} />
      <table className="table"><thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSel(all ? new Set() : new Set(shown.map((a) => a.id)))} /></th><th style={{ width: 70 }}>Done</th><th>Subject</th><th>Deal</th><th>Priority</th><th>Contact contact</th><th>Organization</th><th>Due date</th><th>Owner</th></tr></thead>
        <tbody>{shown.map((a) => { const over = !a.done && a.dueDate < today; const tod = !a.done && a.dueDate === today; const tone = over ? 'var(--bad)' : tod ? 'var(--ok)' : undefined; return (
          <tr key={a.id} className={sel.has(a.id) ? 'sel' : ''}><td className="chk"><input type="checkbox" aria-label="Select" checked={sel.has(a.id)} onChange={() => { const n = new Set(sel); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); setSel(n); }} /></td>
            <td style={{ textAlign: 'center' }}><button className={`done-dot ${a.done ? 'on' : ''}`} disabled={!can('activities:write')} aria-label={`Mark ${a.subject} ${a.done ? 'not done' : 'done'}`} onClick={() => toggle(a)}>{a.done && <Icon name="check" size={13} />}</button></td>
            <td style={{ color: tone ?? 'var(--link)', textDecoration: a.done ? 'line-through' : undefined, maxWidth: 320, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={a.subject}><Icon name={ICON[a.type]!} size={16} style={{ verticalAlign: -3, marginRight: 6 }} />{a.subject}</td>
            <td style={{ maxWidth: 240, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.dealId ? <a href={`/deals/${a.dealId}/`} style={{ color: tone }}>{names[a.dealId] || 'Deal'}</a> : a.leadId ? <a href={`/leads/${a.leadId}/`} style={{ color: tone }}>{names[a.leadId] || 'Lead'}</a> : ''}</td>
            <td>{a.priority ?? ''}</td>
            <td>{a.contactId && <a className="chipname" href={`/contacts/${a.contactId}/`} style={{ color: tone }}>{names[a.contactId] || 'Contact'}</a>}</td>
            <td>{a.organizationId && <a href={`/organizations/${a.organizationId}/`}>{names[a.organizationId] || 'Organization'}</a>}</td>
            <td style={{ color: tone }}>{dateOnly(a.dueDate)}{a.dueTime ? ` ${a.dueTime}` : ''}</td>
            <td>{users.find((u) => u.id === a.ownerId)?.name}</td></tr>); })}</tbody></table>
      {!loading && shown.length === 0 && <Empty>No activities here. Add one with “+ Activity”.</Empty>}
    </>
  );
}

function MonthView({ onNew }: { onNew: (date: string) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const [items, setItems] = useState<Activity[]>([]); const [error, setError] = useState<unknown>();
  const days = useMemo(() => { const start = new Date(month); start.setDate(1 - ((start.getDay() + 6) % 7)); return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; }); }, [month]);
  const load = useCallback(async () => {
    try { const r = await get<Page<Activity>>('/calendar/events', { from: iso(days[0]!), to: iso(days[41]!) }); setItems(r.items); setError(undefined); } catch (e) { setError(e); }
  }, [days]);
  useEffect(() => { void load(); }, [load]);
  const byDay = useMemo(() => { const m = new Map<string, Activity[]>(); for (const a of items) m.set(a.dueDate, [...(m.get(a.dueDate) ?? []), a]); return m; }, [items]);
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  return (
    <>
      <div className="bar"><Button small onClick={() => shift(-1)} aria-label="Previous month"><Icon name="chevronRight" size={14} style={{ transform: 'rotate(180deg)' }} /></Button><strong style={{ minWidth: 150, textAlign: 'center' }}>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong><Button small onClick={() => shift(1)} aria-label="Next month"><Icon name="chevronRight" size={14} /></Button>
        <Button small onClick={() => { const d = new Date(); d.setDate(1); setMonth(d); }}>Today</Button></div>
      <ErrorBox error={error} />
      <div className="cal">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="muted" style={{ padding: 8, fontWeight: 700, background: '#fff', borderBottom: '1px solid var(--line)' }}>{d}</div>)}
        {days.map((d) => { const k = iso(d); const list = (byDay.get(k) ?? []).sort((a, b) => (a.dueTime ?? '').localeCompare(b.dueTime ?? ''));
          return <div key={k} onDoubleClick={() => onNew(k)} style={{ minHeight: 100, padding: 4, borderTop: '1px solid var(--line)', borderLeft: '1px solid #f0f0f3', background: d.getMonth() === month.getMonth() ? '#fff' : '#fafafa', outline: k === iso(new Date()) ? '2px solid var(--link)' : undefined, outlineOffset: -2 }}>
            <div className="muted" style={{ fontSize: 12 }}>{d.getDate()}</div>
            {list.slice(0, 4).map((a) => <div key={a.id} title={a.subject} style={{ fontSize: 12, opacity: a.done ? 0.5 : 1, textDecoration: a.done ? 'line-through' : undefined, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer', color: COLOR[a.type] }}
              onClick={async () => { try { await post(`/activities/${a.id}/done`, { done: !a.done }); await load(); } catch (e) { setError(e); } }}>{a.dueTime ?? ''} {a.subject}</div>)}
            {list.length > 4 && <div className="muted" style={{ fontSize: 11 }}>+{list.length - 4} more</div>}</div>; })}
      </div>
      <p className="muted" style={{ fontSize: 12 }}>Double-click a day to add an activity. Click an activity to mark it done. Meetings sync with a connected Google or Microsoft calendar about every 5 minutes.</p>
    </>
  );
}

function ActivityForm({ date, onClose, onSaved }: { date: string; onClose: () => void; onSaved: () => void }) {
  const a = useAction(); const { data } = useAccounts();
  const [f, setF] = useState({ type: 'meeting', subject: '', dueDate: date, dueTime: '10:00', durationMinutes: 30, attendees: '', calendarAccountId: '' });
  return <Modal title="New activity" onClose={onClose}><ErrorBox error={a.error} />
    <div className="row"><Field label="Type"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.keys(ICON).map((t) => <option key={t}>{t}</option>)}</select></Field><Field label="Subject"><input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} autoFocus /></Field></div>
    <div className="row"><Field label="Date"><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field><Field label="Time"><input type="time" value={f.dueTime} onChange={(e) => setF({ ...f, dueTime: e.target.value })} /></Field><Field label="Minutes"><input type="number" min={5} value={f.durationMinutes} onChange={(e) => setF({ ...f, durationMinutes: Number(e.target.value) })} /></Field></div>
    {f.type === 'meeting' && <><Field label="Attendee emails (comma separated)"><input value={f.attendees} onChange={(e) => setF({ ...f, attendees: e.target.value })} /></Field>
      <Field label="Add to calendar"><select value={f.calendarAccountId} onChange={(e) => setF({ ...f, calendarAccountId: e.target.value })}><option value="">Only in Salesync</option>{(data?.calendarAccounts ?? []).map((c) => <option key={c.id} value={c.id}>{c.address}</option>)}</select></Field></>}
    <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.subject.trim()} onClick={() => a.run(async () => {
      await post('/activities', { type: f.type, subject: f.subject.trim(), dueDate: f.dueDate, dueTime: f.dueTime || null, durationMinutes: f.durationMinutes || null,
        attendeeEmails: f.attendees.split(',').map((s) => s.trim()).filter(Boolean), calendarAccountId: f.calendarAccountId || null, participantIds: [] }); onSaved(); })}>Save</Button></div></Modal>;
}
