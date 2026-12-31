'use client';
import { useState } from 'react';
import { Button, Field, Modal } from './ui';
import type { SavedFilter } from '@shared/types/config';

export type Condition = SavedFilter['conditions'][number];
export interface FieldDef { key: string; label: string; type: 'text' | 'number' }
const OPS: [Condition['operator'], string][] = [['eq', 'is'], ['neq', 'is not'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['contains', 'contains'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty']];

                                                                        
export function FilterBuilder({ fields, initial, onApply, onSave, onClose, initialName = '', initialShared = false, title = 'Filter' }: {
  fields: FieldDef[]; initial: { match: 'all' | 'any'; conditions: Condition[] }; initialName?: string; initialShared?: boolean; title?: string;
  onApply: (f: { match: 'all' | 'any'; conditions: Condition[] }) => void; onSave?: (name: string, shared: boolean, f: { match: 'all' | 'any'; conditions: Condition[] }) => Promise<void>; onClose: () => void;
}) {
  const [match, setMatch] = useState(initial.match);
  const [rows, setRows] = useState<Condition[]>(initial.conditions.length ? initial.conditions : [{ field: fields[0]!.key, operator: 'gt', value: 0 }]);
  const [name, setName] = useState(initialName); const [shared, setShared] = useState(initialShared);
  const set = (i: number, p: Partial<Condition>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const cast = (i: number, raw: string) => set(i, { value: fields.find((f) => f.key === rows[i]!.field)?.type === 'number' ? Number(raw) : raw });
  return (
    <Modal title={title} onClose={onClose} wide>
      <Field label="Match"><select value={match} onChange={(e) => setMatch(e.target.value as 'all' | 'any')}><option value="all">All conditions</option><option value="any">Any condition</option></select></Field>
      {rows.map((r, i) => (
        <div className="row" key={i} style={{ marginBottom: 8 }}>
          <select value={r.field} onChange={(e) => set(i, { field: e.target.value })}>{fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select>
          <select value={r.operator} onChange={(e) => set(i, { operator: e.target.value as Condition['operator'] })}>{OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          {r.operator.startsWith('is_') ? <span /> : <input aria-label="value" value={String(r.value ?? '')} onChange={(e) => cast(i, e.target.value)} />}
          <Button small onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove condition">✕</Button>
        </div>
      ))}
      <Button small onClick={() => setRows([...rows, { field: fields[0]!.key, operator: 'eq', value: '' }])}>+ Add condition</Button>
      {onSave && <div className="row" style={{ marginTop: 16, alignItems: 'end' }}>
        <Field label="Save as"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Filter name" /></Field>
        <label><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with team</label>
      </div>}
      <div className="actions">
        <Button onClick={onClose}>Cancel</Button>
        {onSave && <Button disabled={!name.trim()} onClick={async () => { await onSave(name.trim(), shared, { match, conditions: rows }); onClose(); }}>Save</Button>}
        <Button variant="primary" onClick={() => { onApply({ match, conditions: rows }); onClose(); }}>Apply</Button>
      </div>
    </Modal>
  );
}
