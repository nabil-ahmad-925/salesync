'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { Button, ErrorBox, Field, Modal, useAction } from './ui';
import { Icon } from './icons';
import { clock, durationLabel, fromMin, iso, toMin } from './ActivityKit';
import type { SchedulingLink } from '@shared/types/scheduling';

const DAYS = [['sun', 'Sunday'], ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday']] as const;
type Day = (typeof DAYS)[number][0];
type Hours = Partial<Record<Day, { start: string; end: string }[]>>;
const LENGTHS = [15, 30, 45, 60, 90];
const browserTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const zones = (): string[] => { try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone'); } catch { return [browserTz(), 'UTC']; } };
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const blank = () => ({ title: '', slug: '', durationOptions: [30], timezone: browserTz(), weeklyHours: Object.fromEntries(DAYS.slice(1, 6).map(([d]) => [d, [{ start: '09:00', end: '17:00' }]])) as Hours, bufferMinutes: 0, minNoticeHours: 4, maxDaysAhead: 30, isActive: true });
type Draft = ReturnType<typeof blank>;

/** "Manage availability": your general availability for meetings (the backend's scheduling links), with a preview of the times a guest would be offered. */
export function MeetingScheduler({ onClose }: { onClose: () => void }) {
  const [links, setLinks] = useState<SchedulingLink[] | null>(null); const [error, setError] = useState<unknown>();
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null); const [preview, setPreview] = useState<SchedulingLink | null>(null);
  const load = useCallback(async () => { try { setLinks((await get<Page<SchedulingLink>>('/scheduling-links')).items); setError(undefined); } catch (e) { setError(e); } }, []);
  useEffect(() => { void load(); }, [load]);
  const a = useAction();
  if (editing) return <LinkEditor initial={editing.draft} id={editing.id} taken={(links ?? []).filter((l) => l.id !== editing.id).map((l) => l.slug)} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />;
  if (preview) return <SlotPreview link={preview} onClose={() => setPreview(null)} />;
  return (
    <Modal title="Manage availability" onClose={onClose} wide>
      <p className="muted" style={{ marginTop: -6 }}>Set the hours you take meetings, the meeting lengths you offer, and how much notice you need. Busy times in Salesync and in your connected calendar are left out.</p>
      <ErrorBox error={error ?? a.error} />
      {links === null ? <div className="muted">Loading…</div> : links.length === 0 ? <div className="empty" style={{ padding: 24 }}>No availability set up yet.</div> :
        <table className="table"><thead><tr><th>Name</th><th>Lengths</th><th>Hours</th><th>Status</th><th /></tr></thead>
          <tbody>{links.map((l) => <tr key={l.id}>
            <td><b>{l.title}</b><div className="muted" style={{ fontSize: 12 }}>/{l.slug} · {l.timezone}</div></td>
            <td>{l.durationOptions.map(durationLabel).join(', ')}</td>
            <td style={{ fontSize: 12.5 }}>{summary(l.weeklyHours as Hours)}</td>
            <td><button type="button" role="switch" aria-checked={l.isActive} aria-label={`${l.title} is ${l.isActive ? 'on' : 'off'}`} className={`switch ${l.isActive ? 'on' : ''}`}
              onClick={() => a.run(async () => { await patch(`/scheduling-links/${l.id}`, { isActive: !l.isActive }); await load(); })} /> <span className="muted" style={{ fontSize: 12.5 }}>{l.isActive ? 'On' : 'Off'}</span></td>
            <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
              <Button small disabled={!l.isActive} title={l.isActive ? 'See the times a guest would be offered' : 'Turn it on to preview'} onClick={() => setPreview(l)}><Icon name="eye" size={14} /> Preview</Button>{' '}
              <Button small onClick={() => setEditing({ id: l.id, draft: { title: l.title, slug: l.slug, durationOptions: l.durationOptions, timezone: l.timezone, weeklyHours: l.weeklyHours as Hours, bufferMinutes: l.bufferMinutes, minNoticeHours: l.minNoticeHours, maxDaysAhead: l.maxDaysAhead, isActive: l.isActive } })}><Icon name="pencil" size={14} /> Edit</Button>{' '}
              <Button small variant="danger" aria-label={`Delete ${l.title}`} onClick={() => { if (confirm(`Delete “${l.title}”?`)) void a.run(async () => { await del(`/scheduling-links/${l.id}`); await load(); }); }}><Icon name="trash" size={14} /></Button>
            </td></tr>)}</tbody></table>}
      <p className="muted" style={{ fontSize: 12.5 }}><Icon name="info" size={14} style={{ verticalAlign: -2 }} /> Guests can&apos;t book from a link yet: Salesync has no public booking page. Use Preview to check the times you would offer.</p>
      <div className="actions"><Button onClick={onClose}>Close</Button><Button variant="primary" onClick={() => setEditing({ id: null, draft: blank() })}><Icon name="plus" size={15} /> New availability</Button></div>
    </Modal>
  );
}

const summary = (h: Hours) => {
  const on = DAYS.filter(([d]) => h[d]?.length);
  if (!on.length) return <span className="muted">No hours</span>;
  return on.map(([d, n]) => `${n.slice(0, 3)} ${h[d]!.map((w) => `${clock(w.start)}–${clock(w.end)}`).join(', ')}`).join(' · ');
};

function LinkEditor({ initial, id, taken, onClose, onSaved }: { initial: Draft; id: string | null; taken: string[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [d, setD] = useState(initial); const [slugTouched, setSlugTouched] = useState(!!id); const [custom, setCustom] = useState('');
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const tzs = useMemo(zones, []);
  const a = useAction();
  const setDay = (day: Day, w: { start: string; end: string }[] | undefined) => { const h = { ...d.weeklyHours }; if (w && w.length) h[day] = w; else delete h[day]; set({ weeklyHours: h }); };
  const problems = [
    !d.title.trim() && 'Give it a name.', !/^[a-z0-9-]{3,60}$/.test(d.slug) && 'The link name needs 3 to 60 lowercase letters, numbers or dashes.',
    taken.includes(d.slug) && 'You already use that link name.', d.durationOptions.length === 0 && 'Pick at least one meeting length.',
    DAYS.some(([day]) => d.weeklyHours[day]?.some((w) => !w.start || !w.end || w.start >= w.end)) && 'Each time range must end after it starts.',
  ].filter(Boolean) as string[];
  const toggleLen = (n: number) => set({ durationOptions: d.durationOptions.includes(n) ? d.durationOptions.filter((x) => x !== n) : [...d.durationOptions, n].sort((x, y) => x - y) });
  return (
    <Modal title={id ? 'Edit availability' : 'New availability'} onClose={onClose} wide>
      <ErrorBox error={a.error} />
      <div className="row">
        <Field label="Name"><input value={d.title} placeholder="Sales call" autoFocus onChange={(e) => set({ title: e.target.value, ...(slugTouched ? {} : { slug: slugify(e.target.value) }) })} /></Field>
        <Field label="Link name"><input value={d.slug} placeholder="sales-call" onChange={(e) => { setSlugTouched(true); set({ slug: e.target.value.toLowerCase() }); }} /></Field>
      </div>
      <Field label="Meeting lengths offered">
        <div className="chips">{[...new Set([...LENGTHS, ...d.durationOptions])].sort((x, y) => x - y).map((n) => <button key={n} type="button" className={`pill ${d.durationOptions.includes(n) ? 'on' : ''}`} aria-pressed={d.durationOptions.includes(n)} onClick={() => toggleLen(n)}>{durationLabel(n)}</button>)}
          <span className="sched-custom"><input type="number" min={5} max={1440} value={custom} placeholder="Other" aria-label="Other length in minutes" onChange={(e) => setCustom(e.target.value)} /><Button small disabled={!(Number(custom) >= 5 && Number(custom) <= 1440)} onClick={() => { toggleLen(Math.round(Number(custom))); setCustom(''); }}>Add</Button></span></div>
        <span className="muted" style={{ fontSize: 12 }}>The first length is the one Preview uses.</span>
      </Field>
      <Field label="Weekly hours">
        <div className="sched-week">{DAYS.map(([day, name]) => { const w = d.weeklyHours[day]; return <div key={day} className="sched-day">
          <label className="sched-name"><input type="checkbox" checked={!!w?.length} onChange={(e) => setDay(day, e.target.checked ? [{ start: '09:00', end: '17:00' }] : undefined)} /> {name}</label>
          <div className="sched-windows">{w?.length ? w.map((x, i) => <span key={i} className="sched-win">
            <input type="time" aria-label={`${name} from`} value={x.start} onChange={(e) => setDay(day, w.map((y, j) => (j === i ? { ...y, start: e.target.value } : y)))} /> –
            <input type="time" aria-label={`${name} to`} value={x.end} onChange={(e) => setDay(day, w.map((y, j) => (j === i ? { ...y, end: e.target.value } : y)))} />
            <button type="button" className="tbtn" aria-label={`Remove ${name} time range`} onClick={() => setDay(day, w.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button></span>) : <span className="muted">Unavailable</span>}
            {!!w?.length && w.length < 10 && <button type="button" className="tbtn" style={{ color: 'var(--link)' }} onClick={() => { const from = Math.min(toMin(w[w.length - 1]!.end || '17:00'), 22 * 60); setDay(day, [...w, { start: fromMin(from), end: fromMin(Math.min(from + 60, 23 * 60 + 59)) }]); }}><Icon name="plus" size={14} /> Add hours</button>}
          </div></div>; })}</div>
      </Field>
      <div className="row">
        <Field label="Time zone"><select value={d.timezone} onChange={(e) => set({ timezone: e.target.value })}>{(tzs.includes(d.timezone) ? tzs : [d.timezone, ...tzs]).map((z) => <option key={z}>{z}</option>)}</select></Field>
        <Field label="Gap between meetings (minutes)"><input type="number" min={0} max={1440} value={d.bufferMinutes} onChange={(e) => set({ bufferMinutes: Math.max(0, Number(e.target.value) || 0) })} /></Field>
      </div>
      <div className="row">
        <Field label="Minimum notice (hours)"><input type="number" min={0} value={d.minNoticeHours} onChange={(e) => set({ minNoticeHours: Math.max(0, Number(e.target.value) || 0) })} /></Field>
        <Field label="Bookable up to (days ahead)"><input type="number" min={1} max={3650} value={d.maxDaysAhead} onChange={(e) => set({ maxDaysAhead: Math.max(1, Number(e.target.value) || 1) })} /></Field>
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={d.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> On</label>
      {problems.length > 0 && <div className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>{problems[0]}</div>}
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={problems.length > 0} onClick={() => a.run(async () => {
        const body = { ...d, title: d.title.trim() };
        if (id) await patch(`/scheduling-links/${id}`, body); else await post('/scheduling-links', body);
        await onSaved();
      })}>Save</Button></div>
    </Modal>
  );
}

/** The times a guest would be offered on a day: your hours minus anything already in Salesync or your connected calendar. */
function SlotPreview({ link, onClose }: { link: SchedulingLink; onClose: () => void }) {
  const [date, setDate] = useState(iso(new Date())); const [res, setRes] = useState<{ timezone: string; duration: number; slots: string[] } | null>(null); const [error, setError] = useState<unknown>(); const [loading, setLoading] = useState(false);
  useEffect(() => {
    let live = true; setLoading(true);
    get<{ timezone: string; duration: number; slots: string[] }>(`/scheduling-links/${link.id}/slots`, { date })
      .then((r) => { if (live) { setRes(r); setError(undefined); } }).catch((e) => { if (live) { setRes(null); setError(e); } }).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [date, link.id]);
  const max = iso(new Date(Date.now() + link.maxDaysAhead * 86_400_000));
  return (
    <Modal title={`Preview: ${link.title}`} onClose={onClose}>
      <Field label="Day"><input type="date" value={date} min={iso(new Date())} max={max} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
      <ErrorBox error={error} />
      {String((error as Error | undefined)?.message ?? '').includes('No connected calendar') && <p className="muted" style={{ fontSize: 12.5 }}>Connect a Google or Microsoft calendar under “Sync calendars” first, so busy times can be left out.</p>}
      {loading ? <div className="muted">Checking your calendar…</div> : res && (res.slots.length
        ? <><div className="muted" style={{ fontSize: 12.5, marginBottom: 8 }}>{durationLabel(res.duration)} meetings, times in {res.timezone}</div><div className="chips">{res.slots.map((s) => <span key={s} className="pill">{clock(s)}</span>)}</div></>
        : <div className="empty" style={{ padding: 16 }}>No free times on this day.</div>)}
      <div className="actions"><Button onClick={onClose}>Back</Button></div>
    </Modal>
  );
}
