'use client';
import { ask, notify, notifyError } from '@/lib/feedback';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { del, get, patch, post, put, type Page } from '@/lib/api/client';
import { IconAction, RowActions, Button, ErrorBox, Empty, Loading, Spinner, dateTime } from '@/components/ui';
import { useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import { useRef_ } from '@/components/Ref';
import { ConnectedAccounts, useAccounts } from '@/components/Accounts';
import { FilterBuilder, type FieldDef } from '@/components/FilterBuilder';
import { ActivityModal, type ActivityDefaults } from '@/components/ActivityModal';
import { ActivityCalendar, rangeLabel, shiftAnchor, type CalMode } from '@/components/ActivityCalendar';
import { MeetingScheduler } from '@/components/MeetingScheduler';
import {
  Drop, LinkPicker, PRIORITIES, PriorityBadge, RangePicker, TYPES, TYPE_ICON, TYPE_LABEL, addDays, canDelete, canModify, clock, dayLabel, durationLabel, iso, weekStartOf, useLinked,
  type ActType, type Linked, type Ref,
} from '@/components/ActivityKit';
import type { Activity } from '@shared/types/activity';
import type { SavedFilter } from '@shared/types/config';

type Period = 'todo' | 'overdue' | 'today' | 'tomorrow' | 'week' | 'nextweek' | 'custom';
const PERIODS: [Exclude<Period, 'custom'>, string][] = [['todo', 'To-do'], ['overdue', 'Overdue'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', 'This week'], ['nextweek', 'Next week']];
const range = (p: Period, custom: { from: string; to: string }): { from?: string; to?: string } => {
  const t = new Date(); const today = iso(t); const weekStart = weekStartOf(t);
  if (p === 'overdue') return { to: iso(addDays(t, -1)) };
  if (p === 'today') return { from: today, to: today };
  if (p === 'tomorrow') { const d = iso(addDays(t, 1)); return { from: d, to: d }; }
  if (p === 'week') return { from: iso(weekStart), to: iso(addDays(weekStart, 6)) };
  if (p === 'nextweek') return { from: iso(addDays(weekStart, 7)), to: iso(addDays(weekStart, 13)) };
  if (p === 'custom') return { from: custom.from || undefined, to: custom.to || undefined };
  return {};
};

type AdHoc = { match: 'all' | 'any'; conditions: SavedFilter['conditions'] };
const LINKS = ['dealId', 'leadId', 'contactId', 'organizationId'];
const none: AdHoc = { match: 'all', conditions: LINKS.map((field) => ({ field, operator: 'is_empty' as const })) };
const some: AdHoc = { match: 'any', conditions: LINKS.map((field) => ({ field, operator: 'is_not_empty' as const })) };
type Preset = 'unlinked' | 'overdue-linked' | 'overdue-unlinked' | 'deactivated';
const PRESETS: { key: Preset; label: string; admin?: boolean }[] = [
  { key: 'unlinked', label: 'Activities not linked to any deal, lead, person or organization' },
  { key: 'deactivated', label: 'Undone activities assigned to deactivated users', admin: true },
  { key: 'overdue-linked', label: 'Undone overdue activities linked to items' },
  { key: 'overdue-unlinked', label: 'Undone overdue activities not linked to any item' },
];
type Sel = { kind: 'preset'; key: Preset } | { kind: 'saved'; id: string; name: string } | { kind: 'adhoc'; f: AdHoc } | null;

const FIELDS: FieldDef[] = [
  { key: 'subject', label: 'Subject', type: 'text' }, { key: 'type', label: 'Type', type: 'text', options: TYPES.map((t) => [t, TYPE_LABEL[t]]) },
  { key: 'priority', label: 'Priority', type: 'text', options: PRIORITIES.map((p) => [p.key, p.label]) }, { key: 'dueDate', label: 'Due date', type: 'date' },
  { key: 'dueTime', label: 'Start time', type: 'time' }, { key: 'durationMinutes', label: 'Duration in minutes', type: 'number' },
  { key: 'location', label: 'Location', type: 'text' }, { key: 'note', label: 'Note', type: 'text' }, { key: 'attendeeEmails', label: 'Guest email', type: 'text' },
  { key: 'dealId', label: 'Linked deal', type: 'text' }, { key: 'leadId', label: 'Linked lead', type: 'text' },
  { key: 'contactId', label: 'Contact person', type: 'text' }, { key: 'organizationId', label: 'Organization', type: 'text' },
];

export default function ActivitiesPage() {
  const { can, me } = useMe(); const { users } = useRef_(); useCrumbs('Activities');
  const { data: accts } = useAccounts();
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [owner, setOwner] = useState('me'); const [type, setType] = useState<'all' | ActType>('all');
  const [period, setPeriod] = useState<Period>('todo'); const [custom, setCustom] = useState({ from: '', to: '' });
  const [showDone, setShowDone] = useState(false); const [sel, setSel] = useState<Sel>(null);
  const [cal, setCal] = useState<{ mode: CalMode; anchor: string }>(() => ({ mode: 'week', anchor: iso(new Date()) }));
  const [modal, setModal] = useState<{ activity?: Activity; defaults?: ActivityDefaults } | null>(null);
  const [showAccts, setShowAccts] = useState(false); const [scheduler, setScheduler] = useState(false); const [bannerOff, setBannerOff] = useState(true);
  const [builder, setBuilder] = useState<{ saved?: SavedFilter } | null>(null); const [savedTick, setSavedTick] = useState(0);
  const [tick, setTick] = useState(0); const [count, setCount] = useState<{ n: number; more: boolean }>({ n: 0, more: false });
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    if (qs.get('new')) setModal({ defaults: { dueDate: iso(new Date()) } });
    const one = qs.get('activity');
    if (one) get<Activity>(`/activities/${encodeURIComponent(one)}`).then((a) => setModal({ activity: a })).catch(notifyError);
    setView(qs.get('view') === 'calendar' || localStorage.getItem('acts.view') === 'calendar' ? 'calendar' : 'list');
    if (window.matchMedia('(max-width: 760px)').matches) setCal((c) => ({ ...c, mode: 'day' }));
    setShowDone(localStorage.getItem('acts.done') === '1'); setBannerOff(localStorage.getItem('acts.banner') === 'off');
  }, []);
  const pickView = (v: 'list' | 'calendar') => { setView(v); localStorage.setItem('acts.view', v); };
  const ownerName = (id: string) => (id === 'me' ? me.user.name : id === 'everyone' ? 'Everyone' : users.find((u) => u.id === id)?.name ?? 'Deactivated user');
  const filterLabel = sel?.kind === 'saved' ? sel.name : sel?.kind === 'preset' ? 'Suggested filter' : sel?.kind === 'adhoc' ? `Filter (${sel.f.conditions.length})` : ownerName(owner);
  const open = (a: Activity) => setModal({ activity: a });
  const added = () => { setModal(null); setTick((n) => n + 1); };
  const canAdd = can('activities:create');

  return (
    <>
      {accts && accts.calendarAccounts.length === 0 && !bannerOff && !showAccts && can('calendar:own') && <div className="banner big">
        <span className="art"><Icon name="activities" size={34} /><span className="sync"><Icon name="sync" size={14} /></span></span>
        <div className="grow"><b>Set up calendar sync to never miss an important event.</b><div>Enable calendar sync to keep your Google or Microsoft calendar and Salesync in step.</div></div>
        <Button onClick={() => setShowAccts(true)}>Open calendar sync</Button>
        <button className="close" aria-label="Dismiss" onClick={() => { setBannerOff(true); localStorage.setItem('acts.banner', 'off'); }}><Icon name="x" size={18} /></button></div>}
      {showAccts && <div className="card" style={{ marginBottom: 12 }}><div className="fhead" style={{ marginBottom: 8 }}><b className="grow">Calendar sync</b><button className="tbtn" aria-label="Close" onClick={() => setShowAccts(false)}><Icon name="x" size={16} /></button></div><ConnectedAccounts kinds={['calendar']} /></div>}

      <div className="bar">
        <div className="seg views" role="group" aria-label="View"><button className={view === 'list' ? 'on' : ''} aria-label="List view" aria-pressed={view === 'list'} onClick={() => pickView('list')}><Icon name="list" /></button><button className={view === 'calendar' ? 'on' : ''} aria-label="Calendar view" aria-pressed={view === 'calendar'} onClick={() => pickView('calendar')}><Icon name="activities" /></button></div>
        {canAdd && <div className="split green"><Button variant="primary" onClick={() => setModal({ defaults: { dueDate: view === 'calendar' ? cal.anchor : iso(new Date()) } })}><Icon name="plus" size={16} /> Activity</Button>
          {can('calendar:own') && <Drop trigger={(t) => <Button variant="primary" aria-label="More add options" onClick={t}><Icon name="chevronDown" size={14} /></Button>}>
            {(close) => <button onClick={() => { setShowAccts(true); close(); }}><Icon name="sync" size={16} /> Sync calendars</button>}
          </Drop>}</div>}
        {can('calendar:own') && <Drop width={330} trigger={(t, o) => <button className={`btn ${o ? 'on' : ''}`} onClick={t}><Icon name="activities" size={16} /> Meeting scheduler <Icon name="chevronDown" size={14} /></button>}>
          {(close) => <div className="sched-menu"><div className="cap">General availability</div><p>Share your availability for certain meeting types like sales calls and demos.</p>
            <button className="blue" onClick={() => { setScheduler(true); close(); }}><Icon name="gear" size={16} /> Manage availability</button></div>}
        </Drop>}
        <div className="grow" />
        {view === 'list' ? <>
          <span className="count"><button className="tbtn" style={{ padding: 2 }} onClick={() => setTick(tick + 1)} aria-label="Refresh" title="Refresh"><Icon name="refresh" size={17} /></button><b style={{ fontWeight: 600 }}>{count.n}{count.more ? '+' : ''} activit{count.n === 1 ? 'y' : 'ies'}</b><span className="muted" title="Activities matching the type, period and filter. More load at the bottom of the list."><Icon name="info" size={17} /></span></span>
          <Drop align="right" width={390} trigger={(t, o) => <button className={`btn ${sel || owner !== 'me' || o ? 'on' : ''}`} onClick={t}><Icon name="filter" size={16} /> <span className="flabel">{filterLabel}</span> <Icon name="chevronDown" size={14} /></button>}>
            {(close) => <FilterPanel owner={owner} sel={sel} savedTick={savedTick} close={close} onOwner={(o) => { setOwner(o); if (sel?.kind === 'preset' && sel.key === 'deactivated') setSel(null); }} onSel={setSel}
              onNew={() => setBuilder({})} onEdit={(f) => setBuilder({ saved: f })} onDeleted={(id) => { if (sel?.kind === 'saved' && sel.id === id) setSel(null); setSavedTick((n) => n + 1); }} />}
          </Drop>
          <Drop align="right" width={240} trigger={(t) => <button className="btn icon" aria-label="More" onClick={t}><Icon name="more" size={16} /></button>}>
            {(close) => <>
              <label className="menu-check"><input type="checkbox" checked={showDone} onChange={(e) => { setShowDone(e.target.checked); localStorage.setItem('acts.done', e.target.checked ? '1' : '0'); }} /> Show done activities</label>
              {can('calendar:own') && <button onClick={() => { setShowAccts(true); close(); }}><Icon name="sync" size={16} /> Calendar sync settings</button>}
            </>}
          </Drop>
        </> : <>
          <Drop align="right" width={200} trigger={(t) => <button className="btn" onClick={t}>{rangeLabel(cal.mode, cal.anchor)} <Icon name="chevronDown" size={14} /></button>}>
            {(close) => <>{(['day', 'week', 'month'] as CalMode[]).map((m) => <button key={m} onClick={() => { setCal({ ...cal, mode: m }); close(); }}>{m === 'day' ? 'Day' : m === 'week' ? 'Week' : 'Month'}{cal.mode === m && <Icon name="check" size={15} style={{ marginLeft: 'auto', color: 'var(--link)' }} />}</button>)}
              <hr /><label className="menu-check" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>Go to date<input type="date" value={cal.anchor} onChange={(e) => { if (e.target.value) { setCal({ ...cal, anchor: e.target.value }); close(); } }} /></label></>}
          </Drop>
          <div className="seg navseg"><button aria-label="Previous" onClick={() => setCal({ ...cal, anchor: shiftAnchor(cal.mode, cal.anchor, -1) })}><Icon name="chevronRight" size={16} style={{ transform: 'rotate(180deg)' }} /></button>
            <button onClick={() => setCal({ ...cal, anchor: iso(new Date()) })}>Today</button>
            <button aria-label="Next" onClick={() => setCal({ ...cal, anchor: shiftAnchor(cal.mode, cal.anchor, 1) })}><Icon name="chevronRight" size={16} /></button></div>
          <Drop align="right" width={300} trigger={(t, o) => <button className={`btn on-blue ${o ? 'on' : ''}`} onClick={t}><Icon name="filter" size={16} /> <span className="flabel">{ownerName(owner)}</span> <Icon name="chevronDown" size={14} /></button>}>
            {(close) => <OwnerList owner={owner} onPick={(o) => { setOwner(o); close(); }} />}
          </Drop>
        </>}
      </div>

      <div className="bar" style={{ gap: 6 }}>
        <div className="tpills" role="group" aria-label="Activity type">
          <button className={`all ${type === 'all' ? 'on' : ''}`} aria-pressed={type === 'all'} onClick={() => setType('all')}>All</button><span className="sep" />
          {TYPES.filter((t) => t !== 'lunch').map((t) => <button key={t} className={type === t ? 'on' : ''} aria-pressed={type === t} onClick={() => setType(type === t ? 'all' : t)}><Icon name={TYPE_ICON[t]} size={15} />{TYPE_LABEL[t]}</button>)}
        </div>
        <div className="grow" />
        {view === 'list' && <div className="periods" role="group" aria-label="Period">
          {PERIODS.map(([k, l]) => <button key={k} className={period === k ? 'on' : ''} aria-pressed={period === k} onClick={() => setPeriod(k)}>{l}</button>)}
          <Drop align="right" width={590} trigger={(t) => <button className={period === 'custom' ? 'on' : ''} onClick={t}>{period === 'custom' && custom.from ? `${dayLabel(custom.from)} – ${dayLabel(custom.to || custom.from)}` : 'Select period'} <Icon name="chevronDown" size={13} style={{ verticalAlign: -2 }} /></button>}>
            {(close) => <RangePicker from={custom.from} to={custom.to} onCancel={close} onApply={(from, to) => { setCustom({ from, to }); setPeriod('custom'); close(); }} />}
          </Drop>
        </div>}
      </div>

      {view === 'list'
        ? <ListView owner={owner} type={type} period={period} custom={custom} showDone={showDone} sel={sel} tick={tick} onOpen={open} onCount={setCount} />
        : <ActivityCalendar mode={cal.mode} anchor={cal.anchor} owner={owner} type={type} tick={tick} onOpen={open} onDay={(d) => setCal({ mode: 'day', anchor: d })}
          onNew={(d) => canAdd && setModal({ defaults: { ...d, ownerId: owner !== 'me' && owner !== 'everyone' ? owner : undefined } })} />}

      {modal && <ActivityModal activity={modal.activity} defaults={modal.defaults} onClose={() => setModal(null)} onSaved={added} />}
      {scheduler && <MeetingScheduler onClose={() => setScheduler(false)} />}
      {builder && <FilterBuilder fields={FIELDS} title={builder.saved ? 'Edit filter' : 'New filter'}
        initial={builder.saved ? { match: builder.saved.match, conditions: builder.saved.conditions } : { match: 'all', conditions: [{ field: 'subject', operator: 'contains', value: '' }] }}
        initialName={builder.saved?.name} initialShared={builder.saved?.isShared} onClose={() => setBuilder(null)}
        onApply={(f) => setSel({ kind: 'adhoc', f })}
        onSave={async (name, isShared, f) => {
          const s = builder.saved ? await patch<SavedFilter>(`/saved-filters/${builder.saved.id}`, { name, isShared, ...f }) : await post<SavedFilter>('/saved-filters', { name, entityType: 'activity', isShared, ...f });
          setSel({ kind: 'saved', id: s.id, name: s.name }); setSavedTick((n) => n + 1);
        }} />}
    </>
  );
}

function OwnerList({ owner, onPick, q = '' }: { owner: string; onPick: (o: string) => void; q?: string }) {
  const { me } = useMe(); const { users } = useRef_();
  const rows = [{ id: 'everyone', name: 'Everyone' }, { id: 'me', name: `${me.user.name} (You)` }, ...users.filter((u) => u.id !== me.user.id)].filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));
  return <div className="fp-list">{rows.map((r) => <button key={r.id} onClick={() => onPick(r.id)} className={owner === r.id ? 'on' : ''}>
    <Icon name={r.id === 'everyone' ? 'team' : 'contact'} size={15} />{r.name}{owner === r.id && <Icon name="check" size={15} style={{ marginLeft: 'auto' }} />}</button>)}
    {rows.length === 0 && <div className="muted" style={{ padding: 8 }}>No one matches.</div>}</div>;
}

function FilterPanel({ owner, sel, savedTick, close, onOwner, onSel, onNew, onEdit, onDeleted }: {
  owner: string; sel: Sel; savedTick: number; close: () => void; onOwner: (o: string) => void; onSel: (s: Sel) => void; onNew: () => void; onEdit: (f: SavedFilter) => void; onDeleted: (id: string) => void;
}) {
  const { me, can } = useMe();
  const [tab, setTab] = useState<'owners' | 'filters'>(sel ? 'filters' : 'owners'); const [q, setQ] = useState('');
  const [saved, setSaved] = useState<SavedFilter[] | null>(null); const [going, setGoing] = useState<string | null>(null); const [err, setErr] = useState<unknown>();
  useEffect(() => { get<{ items: SavedFilter[] }>('/saved-filters', { entityType: 'activity' }).then((r) => setSaved(r.items)).catch(setErr); }, [savedTick]);
  const match = (s: string) => s.toLowerCase().includes(q.toLowerCase());
  const mineOrAdmin = (f: SavedFilter) => f.ownerId === me.user.id || can('settings:manage');
  return (
    <div className="fp" onClick={(e) => e.stopPropagation()}>
      <div className="fp-search"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search owner or filter" aria-label="Search owner or filter" autoFocus /></div>
      <div className="fp-tabs" role="tablist"><button role="tab" aria-selected={tab === 'owners'} className={tab === 'owners' ? 'on' : ''} onClick={() => setTab('owners')}><Icon name="contact" size={18} />Owners</button>
        <button role="tab" aria-selected={tab === 'filters'} className={tab === 'filters' ? 'on' : ''} onClick={() => setTab('filters')}><Icon name="filter" size={18} />Filters</button></div>
      {tab === 'owners' ? <OwnerList owner={owner} q={q} onPick={(o) => { onOwner(o); close(); }} /> : <div className="fp-list">
        <ErrorBox error={err} />
        {PRESETS.filter((p) => (!p.admin || can('users:manage')) && match(p.label)).map((p) => { const on = sel?.kind === 'preset' && sel.key === p.key;
          return <button key={p.key} className={on ? 'on' : ''} onClick={() => { onSel(on ? null : { kind: 'preset', key: p.key }); close(); }}>{p.label}{on && <Icon name="check" size={15} style={{ marginLeft: 'auto', flex: 'none' }} />}</button>; })}
        {!saved && !err && <Loading small label="Loading saved filters…" />}
        {(saved ?? []).filter((f) => match(f.name)).length > 0 && <div className="cap">Saved filters</div>}
        {(saved ?? []).filter((f) => match(f.name)).map((f) => { const on = sel?.kind === 'saved' && sel.id === f.id;
          return <div key={f.id} className={`fp-saved ${on ? 'on' : ''}`}><button onClick={() => { onSel(on ? null : { kind: 'saved', id: f.id, name: f.name }); close(); }}>{f.name}{f.isShared && <span className="muted"> · shared</span>}{on && <Icon name="check" size={15} style={{ marginLeft: 'auto' }} />}</button>
            {mineOrAdmin(f) && <><button className="tbtn" aria-label={`Edit ${f.name}`} onClick={() => { onEdit(f); close(); }}><Icon name="pencil" size={14} /></button>
              <button className="tbtn" aria-label={`Delete ${f.name}`} disabled={!!going} onClick={async () => { if (!await ask(`Delete the filter “${f.name}”?`)) return; setGoing(f.id); try { await del(`/saved-filters/${f.id}`); onDeleted(f.id); } catch (e) { setErr(e); } finally { setGoing(null); } }}>{going === f.id ? <Spinner size={14} /> : <Icon name="trash" size={14} />}</button></>}</div>; })}
        <hr /><button className="blue" onClick={() => { onNew(); close(); }}><Icon name="plus" size={15} /> Add new filter</button>
        {sel && <button onClick={() => { onSel(null); close(); }}><Icon name="x" size={15} /> Clear filter</button>}
      </div>}
    </div>
  );
}

type EditKind = 'subject' | 'priority' | 'due' | 'duration' | 'owner' | 'contact' | 'org' | 'deal' | 'location' | 'note';
interface Col { key: string; label: string; render: (a: Activity) => ReactNode; edit?: EditKind; off?: boolean }

function ListView({ owner, type, period, custom, showDone, sel, tick, onOpen, onCount }: {
  owner: string; type: 'all' | ActType; period: Period; custom: { from: string; to: string }; showDone: boolean; sel: Sel; tick: number; onOpen: (a: Activity) => void; onCount: (c: { n: number; more: boolean }) => void;
}) {
  const { can, me } = useMe(); const { users } = useRef_();
  const [picked, setPicked] = useState<Set<string>>(new Set()); const [bulkBusy, setBulkBusy] = useState(false); const [bulkMsg, setBulkMsg] = useState<string>(); const [bulkVerb, setBulkVerb] = useState('');
  const [gone, setGone] = useState<string[]>([]);
  useEffect(() => { if (sel?.kind === 'preset' && sel.key === 'deactivated') get<{ items: { id: string; isActive: boolean }[] }>('/users').then((r) => setGone(r.items.filter((u) => !u.isActive).map((u) => u.id))).catch(() => setGone([])); }, [sel]);
  const query = useMemo(() => {
    const q: Record<string, string | number | boolean | undefined> = { ...range(period, custom), done: showDone ? 'all' : 'false', limit: 50, type: type === 'all' ? undefined : type,
      ...(owner === 'me' ? { mine: true } : owner === 'everyone' ? {} : { ownerId: owner }) };
    const yesterday = iso(addDays(new Date(), -1));
    if (sel?.kind === 'saved') q.savedFilterId = sel.id;
    if (sel?.kind === 'adhoc') q.filter = JSON.stringify(sel.f);
    if (sel?.kind === 'preset') {
      if (sel.key === 'unlinked') q.filter = JSON.stringify(none);
      if (sel.key === 'overdue-linked' || sel.key === 'overdue-unlinked') Object.assign(q, { done: 'false', from: undefined, to: yesterday, filter: JSON.stringify(sel.key === 'overdue-linked' ? some : none) });
      if (sel.key === 'deactivated') Object.assign(q, { done: 'false', mine: undefined, ownerId: undefined, filter: JSON.stringify({ match: 'all', conditions: [{ field: 'ownerId', operator: 'in', value: gone.length ? gone : ['none'] }] }) });
    }
    return q;
  }, [owner, type, period, custom, showDone, sel, gone]);
  const [flipping, setFlipping] = useState<string | null>(null);
  const list = usePages<Activity>((cursor, limit) => get<Page<Activity>>('/activities', { ...query, cursor, limit }), [query]);
  const { items, loading, error } = list;
  useEffect(() => { if (tick) void list.reload(); }, [tick]);
  useEffect(() => setPicked(new Set()), [query, tick, list.pager.page]);
  const names = useLinked(items);
  const rows = useMemo(() => [...items].sort((a, b) => `${a.dueDate} ${a.dueTime ?? '99'}`.localeCompare(`${b.dueDate} ${b.dueTime ?? '99'}`)), [items]);
  useEffect(() => { onCount({ n: list.seen, more: list.more }); }, [list.seen, list.more, onCount]);
  const today = iso(new Date());
  const tone = (a: Activity) => (a.done ? undefined : a.dueDate < today ? 'var(--bad)' : a.dueDate === today ? 'var(--ok)' : undefined);
  const mod = (a: Activity) => can('activities:update') && canModify(a, me.user.id, can);
  const userName = (id: string) => users.find((u) => u.id === id)?.name ?? (id === me.user.id ? me.user.name : 'Deactivated user');
  const refresh = list.reload;
  const toggle = async (a: Activity) => { setFlipping(a.id); try { await post(`/activities/${a.id}/done`, { done: !a.done }); await refresh(); } catch (e) { notifyError(e); } finally { setFlipping(null); } };
  const label = (id: string, fallback: string) => (names[id] ? names[id].name || fallback : <span className="skel inline" />);
  const nm = (id: string | null) => (id ? names[id] : undefined);

  const cols: Col[] = [
    { key: 'done', label: 'Done', render: (a) => <button className={`done-dot ${a.done ? 'on' : ''}`} disabled={!mod(a) || !!flipping} aria-label={`Mark ${a.subject} ${a.done ? 'not done' : 'done'}`} onClick={() => void toggle(a)}>{flipping === a.id ? <Spinner size={13} /> : a.done && <Icon name="check" size={13} />}</button> },
    { key: 'subject', label: 'Subject', edit: 'subject', render: (a) => <button className="subj" style={{ color: tone(a) ?? 'var(--link)' }} onClick={() => onOpen(a)} title={a.subject}><Icon name={TYPE_ICON[a.type as ActType]} size={16} /><span className={a.done ? 'struck' : ''}>{a.subject}</span></button> },
    { key: 'type', label: 'Type', off: true, render: (a) => TYPE_LABEL[a.type as ActType] },
    { key: 'deal', label: 'Deal', edit: 'deal', render: (a) => (a.dealId ? <a href={`/deals/${a.dealId}/`} style={{ color: tone(a) }}>{label(a.dealId, 'Deal')}</a> : a.leadId ? <a href={`/leads/${a.leadId}/`} style={{ color: tone(a) }}>{label(a.leadId, 'Lead')} <span className="muted">(lead)</span></a> : null) },
    { key: 'priority', label: 'Priority', edit: 'priority', render: (a) => <PriorityBadge p={a.priority} /> },
    { key: 'contact', label: 'Contact person', edit: 'contact', render: (a) => a.contactId && <a className="chipname" href={`/contacts/${a.contactId}/`} style={{ color: tone(a) }}>{label(a.contactId, 'Contact')}</a> },
    { key: 'email', label: 'Email', render: (a) => { const e = nm(a.contactId)?.email; return e && <a className="chipname" href={`mailto:${e}`}>{e}</a>; } },
    { key: 'phone', label: 'Phone', render: (a) => { const p = nm(a.contactId)?.phone; return p && <a href={`tel:${p}`}>{p}</a>; } },
    { key: 'organization', label: 'Organization', edit: 'org', render: (a) => a.organizationId && <a href={`/organizations/${a.organizationId}/`} style={{ color: tone(a) }}>{label(a.organizationId, 'Organization')}</a> },
    { key: 'due', label: 'Due date', edit: 'due', render: (a) => <span style={{ color: tone(a) }}>{dayLabel(a.dueDate)}{a.dueTime ? `, ${clock(a.dueTime)}` : ''}</span> },
    { key: 'duration', label: 'Duration', edit: 'duration', render: (a) => durationLabel(a.durationMinutes) },
    { key: 'owner', label: 'Assigned to user', edit: 'owner', render: (a) => <span style={{ color: tone(a) }}>{userName(a.ownerId)}</span> },
    { key: 'location', label: 'Location', edit: 'location', off: true, render: (a) => a.location },
    { key: 'video', label: 'Video call', off: true, render: (a) => a.videoLink && <a href={a.videoLink} target="_blank" rel="noopener noreferrer">Join</a> },
    { key: 'note', label: 'Note', edit: 'note', off: true, render: (a) => a.note && <span title={a.note}>{a.note}</span> },
    { key: 'guests', label: 'Guests', off: true, render: (a) => a.attendeeEmails.join(', ') },
    { key: 'people', label: 'Other participants', off: true, render: (a) => a.participantIds.map((p) => nm(p)?.name).filter(Boolean).join(', ') },
    { key: 'created', label: 'Add time', off: true, render: (a) => dateTime(a.createdAt) },
    { key: 'doneAt', label: 'Marked as done time', off: true, render: (a) => (a.doneAt ? dateTime(a.doneAt) : '') },
  ];
  const { visible, save } = useColumnPrefs('activities.list', cols);
  const shown = cols.filter((c) => visible[c.key]);
  const all = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const targets = rows.filter((r) => picked.has(r.id));

  async function bulk(verb: string, list: Activity[], call: (a: Activity) => Promise<unknown>) {
    setBulkBusy(true); setBulkVerb(verb); setBulkMsg(undefined); let ok = 0; let failed = 0;
    for (const a of list) { try { await call(a); ok++; } catch { failed++; } }
    const skipped = targets.length - list.length;
    setBulkMsg(`${ok} activit${ok === 1 ? 'y' : 'ies'} ${verb}.${failed ? ` ${failed} could not be changed.` : ''}${skipped ? ` ${skipped} skipped (not allowed or already that way).` : ''}`);
    setBulkBusy(false); setPicked(new Set()); void refresh();
  }
  const [going, setGoing] = useState<string | null>(null);
  const removeOne = async (a: Activity) => {
    if (!await ask(`Delete “${a.subject}”? This cannot be undone.`)) return;
    setGoing(a.id); try { await del(`/activities/${a.id}`); notify('The activity was deleted.'); await refresh(); } catch (e) { notifyError(e); } finally { setGoing(null); }
  };
  const modifiable = targets.filter(mod); const deletable = targets.filter((a) => canDelete(a, me.user.id, can));

  return (
    <>
      <ErrorBox error={error} />
      {bulkMsg && <div className="muted" role="status" style={{ margin: '0 0 8px' }}>{bulkMsg} <button className="linkish" onClick={() => setBulkMsg(undefined)}>Dismiss</button></div>}
      {picked.size > 0 && <div className="bar bulk" role="toolbar" aria-label="Selected activities">
        <b>{picked.size} selected</b>
        {can('activities:update') && <>
          <Button small busy={bulkBusy && bulkVerb === 'marked as done'} disabled={bulkBusy || !modifiable.some((a) => !a.done)} onClick={() => void bulk('marked as done', modifiable.filter((a) => !a.done), (a) => post(`/activities/${a.id}/done`, { done: true }))}><Icon name="check" size={14} /> Mark as done</Button>
          <Button small busy={bulkBusy && bulkVerb === 'marked as not done'} disabled={bulkBusy || !modifiable.some((a) => a.done)} onClick={() => void bulk('marked as not done', modifiable.filter((a) => a.done), (a) => post(`/activities/${a.id}/done`, { done: false }))}>Mark as not done</Button>
          <select aria-label="Assign selected to" value="" disabled={bulkBusy || !modifiable.length} onChange={(e) => { const id = e.target.value; if (id) void bulk('reassigned', modifiable.filter((a) => a.ownerId !== id), (a) => patch(`/activities/${a.id}`, { ownerId: id })); }}>
            <option value="">{bulkBusy && bulkVerb === 'reassigned' ? 'Assigning…' : 'Assign to…'}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.id === me.user.id ? `${u.name} (You)` : u.name}</option>)}</select>
        </>}
        {(can('activities:delete') || can('activities:delete_own')) && <Button small variant="danger" busy={bulkBusy && bulkVerb === 'deleted'} disabled={bulkBusy || !deletable.length}
          onClick={async () => { if (await ask(`Delete ${deletable.length} activit${deletable.length === 1 ? 'y' : 'ies'}? This cannot be undone.`)) void bulk('deleted', deletable, (a) => del(`/activities/${a.id}`)); }}><Icon name="trash" size={14} /> Delete</Button>}
        <div className="grow" /><button className="linkish" onClick={() => setPicked(new Set())}>Clear selection</button>
      </div>}
      <div className={`tablewrap updating ${loading && rows.length ? 'on' : ''}`} aria-busy={loading}>
        <table className="table acts cards">
          <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))} /></th>
            {shown.map((c) => <th key={c.key} className={`c-${c.key}`}>{c.label}</th>)}
            <th className="rowmenu"><ColumnsButton cols={cols} visible={visible} save={save} /></th></tr></thead>
          <tbody>{loading && !rows.length && Array.from({ length: 6 }, (_, i) => <tr key={i} aria-hidden="true"><td className="chk" />{shown.map((c) => <td key={c.key}><span className="skel" style={{ width: c.key === 'done' ? 20 : `${50 + ((i * 17 + c.label.length * 9) % 45)}%` }} /></td>)}<td className="rowmenu" /></tr>)}{rows.map((a) => <tr key={a.id} className={`${picked.has(a.id) ? 'sel' : ''} ${a.done ? 'is-done' : ''}`}>
            <td className="chk"><input type="checkbox" aria-label={`Select ${a.subject}`} checked={picked.has(a.id)} onChange={() => { const n = new Set(picked); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); setPicked(n); }} /></td>
            {shown.map((c) => <Cell key={c.key} a={a} col={c} editable={!!c.edit && mod(a)} names={names} onSaved={() => void refresh()} />)}
            <td className="rowmenu"><RowActions><IconAction icon={mod(a) ? 'pencil' : 'eye'} label={`${mod(a) ? 'Edit' : 'View'} ${a.subject}`} onClick={() => onOpen(a)} />
              {canDelete(a, me.user.id, can) && <IconAction danger icon="trash" label={`Delete ${a.subject}`} busy={going === a.id} disabled={!!going || bulkBusy} onClick={() => void removeOne(a)} />}</RowActions></td></tr>)}</tbody>
        </table>
      </div>
      {!loading && rows.length === 0 && <Empty>No activities here.{can('activities:create') ? ' Add one with “+ Activity”.' : ''}</Empty>}
      <Pager {...list.pager} />
    </>
  );
}

function useColumnPrefs(viewKey: string, cols: Col[]) {
  const defaults = useMemo(() => Object.fromEntries(cols.map((c) => [c.key, !c.off])), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [visible, setVisible] = useState<Record<string, boolean>>(defaults);
  useEffect(() => { get<{ columns: { key: string; visible: boolean }[] }>(`/view-preferences/${viewKey}`).then((p) => { if (p.columns.length) setVisible((v) => ({ ...v, ...Object.fromEntries(p.columns.map((c) => [c.key, c.visible])) })); }).catch(() => undefined /* the default columns are used */); }, [viewKey]);
  const save = (v: Record<string, boolean>) => { setVisible(v); void put(`/view-preferences/${viewKey}`, { columns: Object.entries(v).map(([key, vis]) => ({ key, visible: vis })) }).then(() => notify('Columns saved.')).catch(notifyError); };
  return { visible, save, defaults };
}

function Float({ anchor, width: wanted, onClose, children }: { anchor: HTMLElement; width: number; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null); const [, moved] = useState(0); const width = Math.min(wanted, document.documentElement.clientWidth - 16);
  const r = anchor.getBoundingClientRect();
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    // Follows its cell while the page scrolls (opening a phone keyboard scrolls too); closes once the cell is out of view.
    const s = (e: Event) => { if (ref.current?.contains(e.target as Node)) return; const b = anchor.getBoundingClientRect(); if (b.bottom < 0 || b.top > document.documentElement.clientHeight) onClose(); else moved((n) => n + 1); };
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k); window.addEventListener('scroll', s, true);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); window.removeEventListener('scroll', s, true); };
  }, [anchor, onClose]);
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 12));
  const below = window.innerHeight - r.bottom > 300;
  return <div ref={ref} className="float" style={{ left, width, ...(below ? { top: r.bottom + 4 } : { bottom: window.innerHeight - r.top + 4 }) }}>{children}</div>;
}

function ColumnsButton({ cols, visible, save }: { cols: Col[]; visible: Record<string, boolean>; save: (v: Record<string, boolean>) => void }) {
  const btn = useRef<HTMLButtonElement>(null); const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(visible); const [q, setQ] = useState('');
  useEffect(() => { if (open) { setDraft(visible); setQ(''); } }, [open, visible]);
  const n = cols.filter((c) => draft[c.key]).length;
  return (<>
    <button ref={btn} className="tbtn" style={{ padding: 2, color: 'var(--muted)' }} onClick={() => setOpen(!open)} aria-label="Customize columns" title="Customize columns"><Icon name="gear" size={17} /></button>
    {open && btn.current && <Float anchor={btn.current} width={320} onClose={() => setOpen(false)}>
      <div className="fl-h"><b>Customize columns</b></div>
      <div className="fp-search" style={{ margin: '0 0 8px' }}><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" aria-label="Search columns" autoFocus /></div>
      <div className="cap">Visible ({n}/{cols.length})</div>
      <div className="fl-cols">{cols.filter((c) => c.label.toLowerCase().includes(q.toLowerCase())).map((c) => <label key={c.key}><input type="checkbox" checked={!!draft[c.key]} onChange={(e) => setDraft({ ...draft, [c.key]: e.target.checked })} /> {c.label}</label>)}</div>
      <div className="fl-foot"><button className="linkish" onClick={() => setDraft(Object.fromEntries(cols.map((c) => [c.key, !c.off])))}>Default columns</button><div className="grow" />
        <button className="btn sm" onClick={() => setOpen(false)}>Cancel</button><button className="btn sm primary" disabled={n === 0} onClick={() => { save(draft); setOpen(false); }}>Save</button></div>
    </Float>}
  </>);
}

function Cell({ a, col, editable, names, onSaved }: { a: Activity; col: Col; editable: boolean; names: Record<string, Linked>; onSaved: () => void }) {
  const td = useRef<HTMLTableCellElement>(null); const [open, setOpen] = useState(false);
  return <td ref={td} data-label={col.label} className={`c-${col.key} ${editable ? 'editable' : ''} ${open ? 'editing' : ''}`}>
    <div className="cell-in">{col.render(a)}</div>
    {editable && <button className="cell-pen" aria-label={`Edit ${col.label.toLowerCase()} of ${a.subject}`} onClick={() => setOpen(true)}><Icon name="pencil" size={14} /></button>}
    {open && td.current && <Float anchor={td.current} width={340} onClose={() => setOpen(false)}><InlineEditor a={a} kind={col.edit!} label={col.label} names={names} onDone={() => { setOpen(false); onSaved(); }} onCancel={() => setOpen(false)} /></Float>}
  </td>;
}

function InlineEditor({ a, kind, label, names, onDone, onCancel }: { a: Activity; kind: EditKind; label: string; names: Record<string, Linked>; onDone: () => void; onCancel: () => void }) {
  const { me } = useMe(); const { users } = useRef_();
  const ref = (k: Ref['kind'], id: string | null): Ref[] => (id ? [{ kind: k, id, name: names[id]?.name ?? '' }] : []);
  const [v, setV] = useState<Record<string, string>>({ subject: a.subject, priority: a.priority ?? '', date: a.dueDate, time: a.dueTime ?? '', duration: a.durationMinutes ? String(a.durationMinutes) : '', owner: a.ownerId, location: a.location ?? '', note: a.note ?? '' });
  const [pick, setPick] = useState<Ref[]>(kind === 'contact' ? ref('contacts', a.contactId) : kind === 'org' ? ref('organizations', a.organizationId) : kind === 'deal' ? (a.dealId ? ref('deals', a.dealId) : ref('leads', a.leadId)) : []);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>();
  const body = (clear: boolean): Partial<Activity> => {
    switch (kind) {
      case 'subject': return { subject: v.subject.trim() };
      case 'priority': return { priority: clear || !v.priority ? null : (v.priority as Activity['priority']) };
      case 'due': return { dueDate: v.date, dueTime: v.time || null };
      case 'duration': return { durationMinutes: clear || !Number(v.duration) ? null : Math.round(Number(v.duration)) };
      case 'owner': return { ownerId: v.owner };
      case 'contact': return { contactId: clear ? null : pick[0]?.id ?? null };
      case 'org': return { organizationId: clear ? null : pick[0]?.id ?? null };
      case 'deal': { const p = clear ? undefined : pick[0]; return { dealId: p?.kind === 'deals' ? p.id : null, leadId: p?.kind === 'leads' ? p.id : null }; }
      case 'location': return { location: clear ? null : v.location.trim() || null };
      case 'note': return { note: clear ? null : v.note.trim() || null };
    }
  };
  const go = async (clear = false) => { setBusy(true); setError(undefined); try { await patch(`/activities/${a.id}`, body(clear)); onDone(); } catch (e) { setError(e); setBusy(false); } };
  const clearable = !['subject', 'due', 'owner'].includes(kind);
  const invalid = (kind === 'subject' && !v.subject.trim()) || (kind === 'due' && !v.date);
  const set = (k: string) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!invalid) void go(); }}>
      <div className="fl-h"><b>Edit {label.toLowerCase()}</b><div className="grow" /><button type="button" className="tbtn" aria-label="Close" onClick={onCancel}><Icon name="x" size={16} /></button></div>
      {kind === 'subject' && <input value={v.subject} onChange={set('subject')} aria-label="Subject" autoFocus style={{ width: '100%' }} />}
      {kind === 'priority' && <select value={v.priority} onChange={set('priority')} aria-label="Priority" autoFocus style={{ width: '100%' }}><option value="">None</option>{PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>}
      {kind === 'due' && <div className="row"><input type="date" value={v.date} onChange={set('date')} aria-label="Due date" autoFocus /><input type="time" value={v.time} onChange={set('time')} aria-label="Start time" /></div>}
      {kind === 'duration' && <input type="number" min={1} value={v.duration} onChange={set('duration')} aria-label="Duration in minutes" placeholder="Minutes" autoFocus style={{ width: '100%' }} />}
      {kind === 'owner' && <select value={v.owner} onChange={set('owner')} aria-label="Assigned to" autoFocus style={{ width: '100%' }}>{users.map((u) => <option key={u.id} value={u.id}>{u.id === me.user.id ? `${u.name} (You)` : u.name}</option>)}{!users.some((u) => u.id === v.owner) && <option value={v.owner}>Deactivated user</option>}</select>}
      {kind === 'contact' && <LinkPicker kinds={['contacts']} value={pick} onChange={setPick} placeholder="Search people" icon="contact" autoFocus />}
      {kind === 'org' && <LinkPicker kinds={['organizations']} value={pick} onChange={setPick} placeholder="Search organizations" icon="org" autoFocus />}
      {kind === 'deal' && <LinkPicker kinds={['deals', 'leads']} value={pick} onChange={setPick} placeholder="Search deals and leads" icon="dollar" autoFocus />}
      {kind === 'location' && <input value={v.location} onChange={set('location')} aria-label="Location" autoFocus style={{ width: '100%' }} />}
      {kind === 'note' && <textarea value={v.note} onChange={set('note')} aria-label="Note" autoFocus />}
      <ErrorBox error={error} />
      <div className="fl-foot">{clearable && <button type="button" className="tbtn" aria-label={`Clear ${label.toLowerCase()}`} title="Clear" disabled={busy} onClick={() => void go(true)}><Icon name="trash" size={16} /></button>}
        <div className="grow" /><button type="button" className="btn sm" onClick={onCancel}>Cancel</button><Button small type="submit" variant="primary" busy={busy} disabled={invalid}>Save</Button></div>
    </form>
  );
}
