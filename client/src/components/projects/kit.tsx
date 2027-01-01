'use client';
import { useCallback, useEffect, useState, type InputHTMLAttributes } from 'react';
import { get, put, type Page } from '@/lib/api/client';
import { Drop, addDays, iso, linked, parseDay } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { Modal, initials } from '@/components/ui';
import { notify } from '@/lib/feedback';
import type { BoardColumn, PortfolioProject } from '@shared/types/project-board';
import type { ProjectTask } from '@shared/types/project-task';
import type { SavedFilter } from '@shared/types/config';

export type Project = Omit<PortfolioProject, 'credentials'> & {
  credentials: { id: string; label: string; username: string | null; notes: string | null }[];
  progress: { source: 'tasks' | 'checklist'; done: number; total: number; percent: number };
};
export type Phase = Pick<BoardColumn, 'id' | 'name' | 'color' | 'rank'>;
export type Task = ProjectTask;
export const BOARD_NAME = 'Projects';
export const PHASE_COLORS = ['#64748b', '#2563eb', '#16a34a', '#e0a100', '#d8452f', '#7c3aed', '#0891b2', '#db2777'];

export async function all<T>(path: string, query: Record<string, string | undefined> = {}): Promise<T[]> {
  const out: T[] = []; let cursor: string | undefined;
  do { const p: Page<T> = await get<Page<T>>(path, { ...query, limit: '100', cursor }); out.push(...p.items); cursor = p.nextCursor ?? undefined; } while (cursor && out.length < 5000);
  return out;
}
export const loadPhases = async () => (await get<{ columns: Phase[] }>('/project-board', { limit: 1 })).columns;
// Ranks are compared character by character, the same order the database keeps them in.
export const byRank = (a: { rank: string }, b: { rank: string }) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);

export const today = () => iso(new Date());
export const shortDay = (s: string) => parseDay(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(s.slice(0, 4) !== today().slice(0, 4) ? { year: 'numeric' } : {}) });
export const isLate = (p: Pick<Project, 'endDate' | 'completedOn'>) => !!p.endDate && !p.completedOn && p.endDate < today();
export const stamp = (s: string) => new Date(s).toLocaleDateString(undefined, { dateStyle: 'medium' });
export const taskLate = (t: Pick<Task, 'dueDate' | 'done'>) => !t.done && !!t.dueDate && t.dueDate < today();

export const tagColor = (t: string) => PHASE_COLORS[[...t].reduce((n, c) => n + c.charCodeAt(0), 0) % PHASE_COLORS.length]!;
export const Tags = ({ tags }: { tags: string[] }) => <span className="ptags">{tags.map((t) => <span key={t} className="ptag" style={{ background: tagColor(t) }}>{t}</span>)}</span>;

export function Ring({ percent, title }: { percent: number; title: string }) {
  const r = 9; const c = 2 * Math.PI * r;
  return <svg className="ring" width="22" height="22" viewBox="0 0 22 22" role="img" aria-label={title}><title>{title}</title>
    <circle cx="11" cy="11" r={r} fill="none" stroke="#e4e4e8" strokeWidth="3" />
    <circle cx="11" cy="11" r={r} fill="none" stroke="var(--ok)" strokeWidth="3" strokeDasharray={`${(percent / 100) * c} ${c}`} transform="rotate(-90 11 11)" /></svg>;
}
export const People = ({ ids, users }: { ids: string[]; users: { id: string; name: string }[] }) => (
  <span className="people">{ids.map((id) => { const n = users.find((u) => u.id === id)?.name ?? 'Deactivated user'; return <span key={id} className="avatar" title={n}>{initials(n)}</span>; })}</span>
);

export function PeoplePicker({ value, users, onChange, placeholder, max = 50 }: { value: string[]; users: { id: string; name: string }[]; onChange: (v: string[]) => void; placeholder: string; max?: number }) {
  const [q, setQ] = useState('');
  const names = value.map((id) => users.find((u) => u.id === id)?.name ?? 'Deactivated user');
  return <Drop width={260} trigger={(t) => <button type="button" className="pickbtn" onClick={t}><Icon name="contact" size={15} /><span className={value.length ? '' : 'muted'}>{value.length ? names.join(', ') : placeholder}</span><Icon name="chevronDown" size={13} /></button>}>
    {() => <><input className="menu-search" placeholder="Search people" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
      {users.filter((u) => u.name.toLowerCase().includes(q.toLowerCase())).map((u) => <label key={u.id} className="menu-check">
        <input type="checkbox" checked={value.includes(u.id)} disabled={!value.includes(u.id) && value.length >= max} onChange={(e) => onChange(e.target.checked ? [...value, u.id] : value.filter((x) => x !== u.id))} />{u.name}</label>)}</>}
  </Drop>;
}

/** Saves when the field is left, not on every digit of a typed year. */
export function DateInput({ value, onSave, ...rest }: { value: string | null; onSave: (v: string | null) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'type' | 'defaultValue'>) {
  return <input key={value ?? ''} type="date" defaultValue={value ?? ''} onBlur={(e) => { if (e.target.value !== (value ?? '')) onSave(e.target.value || null); }} {...rest} />;
}

export function useDealNames(ids: string[]) {
  const [names, setNames] = useState<Record<string, string>>({});
  const key = [...new Set(ids)].sort().join(',');
  useEffect(() => {
    let live = true;
    void Promise.all(key.split(',').filter(Boolean).map(async (id) => [id, (await linked('deals', id)).name] as const)).then((p) => { if (live) setNames(Object.fromEntries(p)); });
    return () => { live = false; };
  }, [key]);
  return names;
}

export interface Choice { key: string; label: string; off?: boolean; locked?: boolean }
export function useVisible(viewKey: string, choices: Choice[]) {
  const defaults = Object.fromEntries(choices.map((c) => [c.key, !c.off]));
  const [saved, setSaved] = useState<Record<string, boolean>>({}); const [error, setError] = useState<unknown>();
  useEffect(() => {
    get<{ columns?: { key: string; visible: boolean }[] }>(`/view-preferences/${viewKey}`)
      .then((p) => setSaved(Object.fromEntries((p.columns ?? []).map((c) => [c.key, c.visible])))).catch(() => undefined /* the default fields are used */);
  }, [viewKey]);
  const visible: Record<string, boolean> = { ...defaults, ...saved };
  const save = useCallback(async (v: Record<string, boolean>) => {
    setSaved(v);
    await put(`/view-preferences/${viewKey}`, { columns: Object.entries(v).map(([key, visible]) => ({ key, visible })) });
    setError(undefined); notify('Your choice was saved.');
  }, [viewKey]);
  return { visible, save: (v: Record<string, boolean>) => void save(v).catch(setError), error };
}

export function ChooseFields({ title, note, choices, visible, onSave, onClose }: { title: string; note?: string; choices: Choice[]; visible: Record<string, boolean>; onSave: (v: Record<string, boolean>) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(visible); const [q, setQ] = useState('');
  const list = choices.filter((c) => c.label.toLowerCase().includes(q.toLowerCase()));
  const row = (c: Choice) => <label key={c.key}><input type="checkbox" checked={c.locked || !!draft[c.key]} disabled={c.locked} onChange={(e) => setDraft({ ...draft, [c.key]: e.target.checked })} /> {c.label}</label>;
  return <Modal title={title} small onClose={onClose}>
    {note && <p className="muted">{note}</p>}
    <input className="menu-search" placeholder="Search…" aria-label="Search fields" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
    <div className="fieldlist">
      <div className="cap">Visible</div>{list.filter((c) => c.locked || draft[c.key]).map(row)}
      <div className="cap">Not visible</div>{list.filter((c) => !c.locked && !draft[c.key]).map(row)}
    </div>
    <div className="actions"><button className="linkish" onClick={() => setDraft(Object.fromEntries(choices.map((c) => [c.key, !c.off])))}>Default</button><div style={{ flex: 1 }} />
      <button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => { onSave(draft); onClose(); }}>Save</button></div>
  </Modal>;
}

export type AdHoc = { match: 'all' | 'any'; conditions: SavedFilter['conditions'] };
export function matches(f: AdHoc, row: Record<string, unknown>): boolean {
  const test = (c: AdHoc['conditions'][number]) => {
    const v = row[c.field]; const list = Array.isArray(v) ? v.map(String) : v === null || v === undefined || v === '' ? [] : [String(v)];
    const want = String(c.value ?? '').trim().toLowerCase();
    switch (c.operator) {
      case 'is_empty': return list.length === 0;
      case 'is_not_empty': return list.length > 0;
      case 'eq': return list.some((x) => x.toLowerCase() === want);
      case 'neq': return !list.some((x) => x.toLowerCase() === want);
      case 'contains': return list.some((x) => x.toLowerCase().includes(want));
      case 'in': return list.some((x) => want.split(',').map((s) => s.trim()).includes(x.toLowerCase()));
      default: {
        if (!list.length) return false;
        const n = typeof v === 'number' ? v - Number(want) : list[0]!.slice(0, want.length).localeCompare(want);
        return c.operator === 'gt' ? n > 0 : c.operator === 'gte' ? n >= 0 : c.operator === 'lt' ? n < 0 : n <= 0;
      }
    }
  };
  return f.conditions.length === 0 || (f.match === 'all' ? f.conditions.every(test) : f.conditions.some(test));
}
export const daysBetween = (a: string, b: string) => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
export const shift = (s: string, n: number) => iso(addDays(parseDay(s), n));
