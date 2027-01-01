'use client';
import { useState } from 'react';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { del, patch, post, put, ApiError } from '@/lib/api/client';
import { Button, ErrorBox, Field, useAction } from './ui';
import { Icon } from './icons';
import { useMe } from './AppShell';
import { useRef_, type PipelineFull } from './Ref';
import { Pop } from './AppShell';

interface Row { key: string; id?: string; name: string; probability: number; rotting: boolean; days: number }
const toRows = (p: PipelineFull): Row[] => p.stages.map((s) => ({ key: s.id, id: s.id, name: s.name, probability: s.probability, rotting: s.rottenAfterDays !== null, days: s.rottenAfterDays ?? 7 }));
let counter = 0;
const blank = (name = 'New stage'): Row => ({ key: `new${++counter}`, name, probability: 100, rotting: false, days: 7 });
const Switch = ({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) => <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} />;

function StageColumn({ row, prob, onChange, onDelete, onInsertBefore }: { row: Row; prob: boolean; onChange: (p: Partial<Row>) => void; onDelete: () => void; onInsertBefore: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: row.key });
  return (
    <div ref={setNodeRef} className="pe-col" style={{ transform: CSS.Transform.toString(transform), transition }}>
      <button className="insert" onClick={onInsertBefore} aria-label="Insert a stage here" title="Add stage"><Icon name="plus" size={14} /></button>
      <header>
        <div style={{ minWidth: 0 }}><div className="nm">{row.name || 'Untitled'}</div>{prob && <div className="pr"><Icon name="scale" size={14} /> {row.probability}%</div>}</div>
        <span {...attributes} {...listeners} className="grip" role="button" aria-label="Drag to reorder" title="Drag to reorder">||</span>
      </header>
      <div className="bd">
        <Field label="Name"><input value={row.name} onChange={(e) => onChange({ name: e.target.value })} /></Field>
        {prob && <div className="field"><label className="fhead"><span className="grow">Probability</span><span title="Chance, in percent, that a deal in this stage is won. Used for weighted values."><Icon name="info" size={17} /></span></label>
          <input type="number" min={0} max={100} value={row.probability} onChange={(e) => onChange({ probability: Math.min(100, Math.max(0, Number(e.target.value))) })} /></div>}
        <div className="fhead" style={{ marginTop: 4 }}><Switch on={row.rotting} onChange={(v) => onChange({ rotting: v })} label="Rotting" /><span className="grow">Rotting in (days)</span><span className="muted" title="A deal that stays in this stage longer than this is flagged as rotting on the board."><Icon name="info" size={17} /></span></div>
        {row.rotting && <input type="number" min={1} value={row.days} aria-label="Rotting days" style={{ marginTop: 8, width: '100%' }} onChange={(e) => onChange({ days: Math.max(1, Number(e.target.value)) })} />}
      </div>
      <footer><button className="tbtn" style={{ color: 'var(--muted)' }} onClick={onDelete}><Icon name="trash" size={17} /> Delete Stage</button></footer>
    </div>
  );
}

                                                                                                                                                    
export function PipelineEditor({ onClose, onChanged, initialId, createNew }: { onClose: () => void; onChanged: (id?: string) => void; initialId?: string; createNew?: boolean }) {
  const { pipelines, channels, reload } = useRef_(); const a = useAction(); const { can } = useMe();
  const [selId, setSelId] = useState(createNew ? '' : (initialId ?? pipelines[0]?.id ?? ''));
  const sel = pipelines.find((p) => p.id === selId);
  const isNew = !sel;
  const [name, setName] = useState(sel?.name ?? 'New pipeline'); const [probOn, setProbOn] = useState(sel?.dealProbabilityEnabled ?? false); const [channelId, setChannelId] = useState(sel?.defaultChannelId ?? '');
  const [visible, setVisible] = useState(sel?.isVisible ?? true); const [rows, setRows] = useState<Row[]>(sel ? toRows(sel) : [blank('Qualified'), blank('Contact made'), blank('Proposal made'), blank('Negotiations')]);
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const select = (p: PipelineFull) => { setSelId(p.id); setName(p.name); setProbOn(p.dealProbabilityEnabled); setChannelId(p.defaultChannelId ?? ''); setVisible(p.isVisible); setRows(toRows(p)); setMoveTo({}); };
  const onDragEnd = (e: DragEndEvent) => { if (e.over && e.active.id !== e.over.id) setRows((r) => arrayMove(r, r.findIndex((x) => x.key === e.active.id), r.findIndex((x) => x.key === e.over!.id))); };
  const removed = (sel?.stages ?? []).filter((s) => !rows.some((r) => r.id === s.id));
  const stagesBody = () => rows.map((r) => ({ id: r.id, name: r.name, probability: r.probability, rottenAfterDays: r.rotting ? r.days : null }));
  const save = () => a.run(async () => {
    if (!sel) {
      const p = await post<PipelineFull>('/pipelines', { name, isVisible: visible, defaultChannelId: channelId || null, dealProbabilityEnabled: probOn, stages: stagesBody().map(({ id: _id, ...s }) => s) });
      await reload(); onChanged(p.id); onClose(); return;
    }
    await patch(`/pipelines/${sel.id}`, { name, dealProbabilityEnabled: probOn, defaultChannelId: channelId || null, isVisible: visible });
    try { await put(`/pipelines/${sel.id}/stages`, { stages: stagesBody(), moveDealsTo: moveTo }); }
    catch (e) { if (e instanceof ApiError && e.status === 409) throw new Error(`${e.message}. Choose where its deals should go in the “Deleted stages” box below.`); throw e; }
    await reload(); onChanged(sel.id); onClose();
  });
  const reorder = (dir: -1 | 1) => a.run(async () => { const ids = pipelines.map((p) => p.id); const i = ids.indexOf(selId); const j = i + dir; if (i < 0 || j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j]!, ids[i]!]; await post('/pipelines/reorder', { ids }); await reload(); onChanged(); });
  return (
    <div className="drawer-wrap" style={{ background: '#fff', inset: '60px 0 0 204px', display: 'block', overflow: 'auto', padding: '16px 22px' }} role="dialog" aria-label="Edit pipeline">
      <div className="pe-bar">
        <label className="n" htmlFor="pname">Pipeline name</label><input id="pname" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 240 }} />
        {!visible && <span className="badge" style={{ background: '#64748b' }}>Hidden</span>}
        <Pop trigger={(t) => <button className="btn icon" aria-label="Pipeline settings" title="Pipeline settings" onClick={t}><Icon name="more" size={16} /></button>} align="left">
          <div style={{ width: 290 }} onClick={(e) => e.stopPropagation()}>
            {pipelines.length > 0 && <div className="field" style={{ padding: '6px 10px', margin: 0 }}><label>Edit another pipeline</label><select value={selId} onChange={(e) => { const p = pipelines.find((x) => x.id === e.target.value); if (p) select(p); }}>{isNew && <option value="">(new pipeline)</option>}{pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isVisible ? '' : ' (hidden)'}</option>)}</select></div>}
            <div className="field" style={{ padding: '6px 10px', margin: 0 }}><label>Insights channel</label><select value={channelId} onChange={(e) => setChannelId(e.target.value)}><option value="">None</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div className="fhead" style={{ padding: '8px 10px' }}><Switch on={visible} onChange={setVisible} label="Visible" /><span className="grow">Visible on the Deals page</span></div>
            {sel && can('pipelines:update') && <><hr /><button onClick={() => reorder(-1)}><Icon name="arrowUp" size={16} /> Move pipeline earlier</button><button onClick={() => reorder(1)}><Icon name="arrowDown" size={16} /> Move pipeline later</button></>}
              {sel && can('pipelines:delete') && <button style={{ color: 'var(--bad)' }} onClick={() => a.run(async () => { if (confirm(`Delete pipeline “${sel.name}”?`)) { await del(`/pipelines/${sel.id}`); await reload(); onChanged(); onClose(); } })}><Icon name="trash" size={16} /> Delete pipeline</button>}
          </div>
        </Pop>
        <div style={{ flex: 1 }} />
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Switch on={probOn} onChange={setProbOn} label="Deal probability" /> Deal probability <span className="muted" title="Turn on to set a win probability for each stage, and override it per deal."><Icon name="info" size={17} /></span></label>
        <span style={{ width: 1, height: 28, background: 'var(--line)' }} />
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={a.busy} disabled={!can(sel ? 'pipelines:update' : 'pipelines:create') || !name.trim() || rows.length === 0 || rows.some((r) => !r.name.trim())} onClick={save}>Save changes</Button>
      </div>
      <ErrorBox error={a.error} />
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={rows.map((r) => r.key)} strategy={horizontalListSortingStrategy}>
          <div className="pe-cols">
            {rows.length === 0 && <Button onClick={() => setRows([blank()])}>+ Add the first stage</Button>}
            {rows.map((r, i) => <StageColumn key={r.key} row={r} prob={probOn} onChange={(p) => setRows(rows.map((x) => (x.key === r.key ? { ...x, ...p } : x)))} onDelete={() => setRows(rows.filter((x) => x.key !== r.key))}
              onInsertBefore={() => setRows([...rows.slice(0, i), blank(), ...rows.slice(i)])} />)}
            {rows.length > 0 && <div className="pe-end"><button className="insert" onClick={() => setRows([...rows, blank()])} aria-label="Add stage at the end" title="Add stage"><Icon name="plus" size={14} /></button></div>}
          </div>
        </SortableContext>
      </DndContext>
      {removed.length > 0 && rows.length > 0 && <div className="card" style={{ marginTop: 10, maxWidth: 560 }}>
        <strong>Deleted stages.</strong> A stage that holds deals cannot be removed until its deals move to another stage of this pipeline:
        {removed.map((s) => <div key={s.id} className="row" style={{ marginTop: 8, alignItems: 'center' }}><span>{s.name} →</span><select value={moveTo[s.id] ?? ''} onChange={(e) => setMoveTo({ ...moveTo, [s.id]: e.target.value })}><option value="">(no deals here)</option>{rows.filter((r) => r.id).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>)}</div>}
    </div>
  );
}
