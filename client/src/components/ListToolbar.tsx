'use client';
import { useEffect, useState } from 'react';
import { get, post, put } from '@/lib/api/client';
import { FilterBuilder, type Condition, type FieldDef } from './FilterBuilder';
import { Button, Modal } from './ui';
import { Icon } from './icons';
import { Pop } from './AppShell';
import type { ReactNode } from 'react';
import type { SavedFilter } from '@shared/types/config';

export interface AdHoc { match: 'all' | 'any'; conditions: Condition[] }
export interface ColumnDef<T> { key: string; label: string; render: (row: T) => React.ReactNode; num?: boolean; defaultOff?: boolean }

                                                                   
export function FilterBar({ entityType, fields, savedId, setSavedId, adhoc, setAdhoc }: {
  entityType: SavedFilter['entityType']; fields: FieldDef[]; savedId: string; setSavedId: (id: string) => void; adhoc: AdHoc | null; setAdhoc: (a: AdHoc | null) => void;
}) {
  const [saved, setSaved] = useState<SavedFilter[]>([]);
  const [open, setOpen] = useState(false);
  const load = () => get<{ items: SavedFilter[] }>('/saved-filters', { entityType }).then((r) => setSaved(r.items)).catch(() => undefined);
  useEffect(() => { void load(); }, [entityType]);
  return (
    <>
      <select value={savedId} onChange={(e) => { setSavedId(e.target.value); setAdhoc(null); }} aria-label="Saved filter">
        <option value="">All records</option>{saved.map((f) => <option key={f.id} value={f.id}>{f.name}{f.isShared ? ' (shared)' : ''}</option>)}
      </select>
      <Button onClick={() => setOpen(true)}>{adhoc ? `Filter (${adhoc.conditions.length})` : 'Filter'}</Button>
      {(adhoc || savedId) && <Button small onClick={() => { setAdhoc(null); setSavedId(''); }}>Clear</Button>}
      {open && <FilterBuilder fields={fields} initial={adhoc ?? { match: 'all', conditions: [] }} onClose={() => setOpen(false)}
        onApply={(f) => { setAdhoc(f); setSavedId(''); }}
        onSave={async (name, isShared, f) => { const created = await post<SavedFilter>('/saved-filters', { name, entityType, isShared, ...f }); await load(); setSavedId(created.id); setAdhoc(null); }} />}
    </>
  );
}

                                                                                    
export function useColumns<T>(viewKey: string, defs: ColumnDef<T>[]) {
  const [visible, setVisible] = useState<Record<string, boolean>>(() => Object.fromEntries(defs.map((d) => [d.key, !d.defaultOff])));
  useEffect(() => { get<{ columns: { key: string; visible: boolean }[] }>(`/view-preferences/${viewKey}`).then((p) => { if (p.columns.length) setVisible((v) => ({ ...v, ...Object.fromEntries(p.columns.map((c) => [c.key, c.visible])) })); }).catch(() => undefined); }, [viewKey]);
  const save = (v: Record<string, boolean>) => { setVisible(v); void put(`/view-preferences/${viewKey}`, { columns: Object.entries(v).map(([key, vis]) => ({ key, visible: vis })) }).catch(() => undefined); };
  return { cols: defs.filter((d) => visible[d.key]), visible, save };
}
export function ColumnPicker<T>({ defs, visible, save }: { defs: ColumnDef<T>[]; visible: Record<string, boolean>; save: (v: Record<string, boolean>) => void }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button small onClick={() => setOpen(true)} aria-label="Column settings">⚙ Columns</Button>
    {open && <Modal title="Columns" onClose={() => setOpen(false)}>{defs.map((d) => <div key={d.key}><label><input type="checkbox" checked={!!visible[d.key]} onChange={(e) => save({ ...visible, [d.key]: e.target.checked })} /> {d.label}</label></div>)}<div className="actions"><Button onClick={() => setOpen(false)}>Done</Button></div></Modal>}
  </>);
}

                                                                                                              
export function FilterMenu({ entityType, fields, savedId, setSavedId, adhoc, setAdhoc, quickActive, onClearQuick, children }: {
  entityType: SavedFilter['entityType']; fields: FieldDef[]; savedId: string; setSavedId: (id: string) => void; adhoc: AdHoc | null; setAdhoc: (a: AdHoc | null) => void;
  quickActive?: boolean; onClearQuick?: () => void; children?: ReactNode;
}) {
  const [saved, setSaved] = useState<SavedFilter[]>([]); const [builder, setBuilder] = useState(false);
  const load = () => get<{ items: SavedFilter[] }>('/saved-filters', { entityType }).then((r) => setSaved(r.items)).catch(() => undefined);
  useEffect(() => { void load(); }, [entityType]);                                                   
  const active = !!(quickActive || adhoc || savedId);
  return (<>
    <Pop trigger={(t) => <button className={`btn ${active ? 'on' : ''}`} onClick={t}><Icon name="filter" size={16} /> Filter <Icon name="chevronDown" size={14} /></button>}>
      <div style={{ padding: 8, display: 'grid', gap: 8, width: 270 }} onClick={(e) => e.stopPropagation()}>
        {children}
        <select value={savedId} onChange={(e) => { setSavedId(e.target.value); setAdhoc(null); }} aria-label="Saved filter"><option value="">All records</option>{saved.map((f) => <option key={f.id} value={f.id}>{f.name}{f.isShared ? ' (shared)' : ''}</option>)}</select>
        <button className="tbtn" style={{ color: 'var(--link)' }} onClick={() => setBuilder(true)}><Icon name="plus" size={15} /> {adhoc ? `Edit conditions (${adhoc.conditions.length})` : 'Add condition'}</button>
        {active && <Button small onClick={() => { setAdhoc(null); setSavedId(''); onClearQuick?.(); }}>Clear all</Button>}
      </div>
    </Pop>
    {builder && <FilterBuilder fields={fields} initial={adhoc ?? { match: 'all', conditions: [] }} onClose={() => setBuilder(false)}
      onApply={(f) => { setAdhoc(f); setSavedId(''); }}
      onSave={async (name, isShared, f) => { const created = await post<SavedFilter>('/saved-filters', { name, entityType, isShared, ...f }); await load(); setSavedId(created.id); setAdhoc(null); }} />}
  </>);
}

                                                                  
export function ColumnGear<T>({ defs, visible, save, label }: { defs: ColumnDef<T>[]; visible: Record<string, boolean>; save: (v: Record<string, boolean>) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  return (<>
    <button className="tbtn" style={{ padding: 2, color: 'var(--muted)' }} onClick={() => setOpen(true)} aria-label="Choose columns" title="Choose columns"><Icon name="gear" size={17} />{label && ` ${label}`}</button>
    {open && <Modal title="Columns" onClose={() => setOpen(false)}>{defs.map((d) => <div key={d.key} style={{ padding: '4px 0' }}><label style={{ display: 'flex', gap: 10, alignItems: 'center' }}><input type="checkbox" checked={!!visible[d.key]} onChange={(e) => save({ ...visible, [d.key]: e.target.checked })} /> {d.label}</label></div>)}<div className="actions"><Button onClick={() => setOpen(false)}>Done</Button></div></Modal>}
  </>);
}

                                                                                                                       
export function ListTable<T extends { id: string }>({ rows, cols, defs, visible, save, rowMenu, selected, setSelected, sort, gearLabel }: {
  rows: T[]; cols: ColumnDef<T>[]; defs: ColumnDef<T>[]; visible: Record<string, boolean>; save: (v: Record<string, boolean>) => void;
  rowMenu?: (row: T) => ReactNode; selected: Set<string>; setSelected: (s: Set<string>) => void;
  sort?: { key: string; asc: boolean; keys: string[]; onSort: (key: string) => void }; gearLabel?: string;
}) {
  const all = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) => { const n = new Set(selected); if (n.has(id)) n.delete(id); else n.add(id); setSelected(n); };
  return (
    <table className="table"><thead><tr>
      <th className="chk"><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSelected(all ? new Set() : new Set(rows.map((r) => r.id)))} /></th>
      {cols.map((c) => <th key={c.key} className={c.num ? 'num' : ''} aria-sort={sort?.key === c.key ? (sort.asc ? 'ascending' : 'descending') : undefined}>{sort?.keys.includes(c.key)
        ? <button className="thsort" onClick={() => sort.onSort(c.key)}>{c.label}{sort.key === c.key && <Icon name={sort.asc ? 'arrowUp' : 'arrowDown'} size={13} />}</button> : c.label}</th>)}
      <th className="rowmenu"><ColumnGear defs={defs} visible={visible} save={save} label={gearLabel} /></th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id} className={selected.has(r.id) ? 'sel' : ''}>
        <td className="chk"><input type="checkbox" aria-label="Select row" checked={selected.has(r.id)} onChange={() => toggle(r.id)} /></td>
        {cols.map((c) => <td key={c.key} className={c.num ? 'num' : ''}>{c.render(r)}</td>)}
        <td className="rowmenu">{rowMenu && <Pop trigger={(t) => <button className="tbtn" style={{ padding: 2 }} aria-label="Row actions" onClick={t}><Icon name="more" size={16} /></button>}>{rowMenu(r)}</Pop>}</td></tr>)}</tbody></table>
  );
}

                                                                   
export const Count = ({ n, more, one, many, onRefresh }: { n: number; more?: boolean; one: string; many: string; onRefresh: () => void }) => (
  <span className="count"><button className="tbtn" style={{ padding: 2 }} onClick={onRefresh} aria-label="Refresh" title="Refresh"><Icon name="refresh" size={17} /></button><b style={{ fontWeight: 600 }}>{n}{more ? '+' : ''} {n === 1 ? one : many}</b></span>
);
