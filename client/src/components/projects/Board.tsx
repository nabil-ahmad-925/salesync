'use client';
import { ask } from '@/lib/feedback';
import { columnSteps, useDragSensors } from '@/lib/drag';
import { useState } from 'react';
import { DndContext, DragOverlay, pointerWithin, rectIntersection, useDraggable, useDroppable, type CollisionDetection, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { del, patch, post } from '@/lib/api/client';
import { Button, ErrorBox, useAction } from '@/components/ui';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { People, PHASE_COLORS, Ring, Tags, byRank, isLate, shortDay, stamp, tagColor, type Choice, type Phase, type Project } from './kit';

export const CARD_FIELDS: Choice[] = [
  { key: 'title', label: 'Title', locked: true }, { key: 'client', label: 'Client' }, { key: 'owner', label: 'Members' }, { key: 'labels', label: 'Labels' }, { key: 'deals', label: 'Deals' },
  { key: 'start', label: 'Start date' }, { key: 'end', label: 'End date' }, { key: 'created', label: 'Project created', off: true }, { key: 'id', label: 'ID', off: true }, { key: 'updated', label: 'Update time', off: true },
];
const PAGE = 50;
// The keyboard has no pointer, so there the card's own box decides where it lands.
const underCard: CollisionDetection = (args) => (args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args));
// A drag ends with a click on the card underneath; this keeps that click from opening it.
let lastDragAt = 0;

interface CardProps { p: Project; fields: Record<string, boolean>; deals: Record<string, string> }

function Card({ p, fields, deals, onOpen }: CardProps & { onOpen: () => void }) {
  const { can } = useMe();
  const drag = useDraggable({ id: p.id, disabled: !can('projects:update') }); const drop = useDroppable({ id: p.id });
  return (
    <div ref={(n) => { drag.setNodeRef(n); drop.setNodeRef(n); }} {...drag.attributes} {...drag.listeners} className={`kcard pcard ${drop.isOver && !drag.isDragging ? 'before' : ''}`}
      style={{ opacity: drag.isDragging ? 0.4 : 1 }} onClick={() => { if (!drag.isDragging && Date.now() - lastDragAt > 400) onOpen(); }} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); else (drag.listeners?.onKeyDown as ((x: unknown) => void) | undefined)?.(e); }}>
      <CardFace p={p} fields={fields} deals={deals} />
    </div>
  );
}

function CardFace({ p, fields, deals }: CardProps) {
  const { users } = useRef_();
  return (
    <>
      {fields.labels && p.tags.length > 0 && <div className="labelbars">{p.tags.slice(0, 5).map((t) => <span key={t} title={t} style={{ background: tagColor(t) }} />)}</div>}
      <div className="t">{p.title}</div>
      {fields.client && p.clientName && <div className="sub">{p.clientName}</div>}
      {fields.deals && p.linkedDealIds.map((id) => <div key={id} className="sub"><Icon name="dollar" size={13} /> {deals[id] || '…'}</div>)}
      {fields.created && <div className="sub">Created {stamp(p.createdAt)}</div>}
      {fields.updated && <div className="sub">Updated {stamp(p.updatedAt)}</div>}
      {fields.id && <div className="sub">ID {p.id}</div>}
      {((fields.start && p.startDate) || (fields.end && p.endDate)) && <div className="dates">
        {fields.start && p.startDate && <span className="dflag" title="Start date"><Icon name="flag" size={13} />{shortDay(p.startDate)}</span>}
        {fields.end && p.endDate && <span className={`dflag ${isLate(p) ? 'late' : ''}`} title="End date"><Icon name="flag" size={13} />{shortDay(p.endDate)}</span>}
        {p.completedOn && <span className="dflag done" title={`Completed ${shortDay(p.completedOn)}`}><Icon name="check" size={13} />Done</span>}
      </div>}
      <div className="foot">{fields.owner && <People ids={p.memberIds} users={users} />}<div style={{ flex: 1 }} /><Ring percent={p.progress.percent} title={`${p.progress.done} of ${p.progress.total} ${p.progress.source === 'tasks' ? 'tasks' : 'checklist items'} done`} /></div>
    </>
  );
}

function Column({ phase, count, children, menu, onAdd }: { phase: Phase; count: number; children: React.ReactNode; menu: React.ReactNode; onAdd?: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: phase.id });
  return <div className={`col ${isOver ? 'over' : ''}`} ref={setNodeRef}>
    <div className="phasehead" style={{ borderTopColor: phase.color }}><div className="grow"><b>{phase.name}</b><small>{count} project{count === 1 ? '' : 's'}</small></div>{menu}</div>
    <div className="cbody">{children}{onAdd && <button className="addcard" aria-label={`Add project to ${phase.name}`} onClick={onAdd}><Icon name="plus" size={18} /></button>}</div>
  </div>;
}

export function Board({ phases, projects, fields, deals, onOpen, onNew, onEdit, onChanged, onError }: {
  phases: Phase[]; projects: Project[]; fields: Record<string, boolean>; deals: Record<string, string>;
  onOpen: (p: Project) => void; onNew: (columnId: string) => void; onEdit: () => void; onChanged: () => void; onError: (e: unknown) => void;
}) {
  const { can } = useMe();
  const sensors = useDragSensors(columnSteps);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [active, setActive] = useState<Project | null>(null);
  const [moved, setMoved] = useState<{ id: string; columnId: string; beforeId: string | null; version: number } | null>(null);
  const inPhase = (id: string) => {
    const list = projects.filter((p) => p.columnId === id).sort(byRank);
    const card = moved && projects.find((p) => p.id === moved.id && p.version === moved.version);
    if (!moved || !card) return list;
    const rest = list.filter((p) => p.id !== card.id);
    if (moved.columnId !== id) return rest;
    const at = rest.findIndex((p) => p.id === moved.beforeId);
    rest.splice(at < 0 ? rest.length : at, 0, card);
    return rest;
  };
  const onDragEnd = async (e: DragEndEvent) => {
    setActive(null); lastDragAt = Date.now();
    const card = projects.find((p) => p.id === e.active.id); const over = e.over ? String(e.over.id) : null; if (!card || !over || over === card.id) return;
    const onCard = projects.find((p) => p.id === over);
    const columnId = onCard?.columnId ?? over;
    if (!onCard && columnId === card.columnId) return;
    const to = { columnId, beforeId: onCard?.id ?? null, version: card.version };
    setMoved({ id: card.id, ...to });
    try { await post(`/projects/${card.id}/move`, to); } catch (err) { setMoved(null); onError(err); }
    onChanged();
  };
  const run = (fn: () => Promise<unknown>) => void fn().then(onChanged).catch(onError);
  return (
    <DndContext sensors={sensors} collisionDetection={underCard} onDragStart={(e: DragStartEvent) => setActive(projects.find((p) => p.id === e.active.id) ?? null)}
      onDragEnd={onDragEnd} onDragCancel={() => { setActive(null); lastDragAt = Date.now(); }}>
      <div className="board pboard">{phases.map((c) => {
        const list = inPhase(c.id); const n = shown[c.id] ?? PAGE;
        return <Column key={c.id} phase={c} count={list.length} onAdd={can('projects:create') ? () => onNew(c.id) : undefined}
          menu={(can('projects:update') || can('projects:delete')) && <Drop align="right" trigger={(t) => <button className="tbtn" aria-label={`${c.name} options`} onClick={t}><Icon name="more" size={16} /></button>}>
            {(close) => <>
              {can('projects:update') && <button onClick={() => { close(); onEdit(); }}><Icon name="pencil" size={15} /> Edit phases</button>}
              {can('projects:delete') && <button disabled={list.length > 0} title={list.length ? 'Move or delete its projects first' : undefined} onClick={async () => { close(); if (await ask(`Delete the phase "${c.name}"?`)) run(() => del(`/project-columns/${c.id}`)); }}><Icon name="trash" size={15} /> Delete phase</button>}
            </>}
          </Drop>}>
          {list.slice(0, n).map((p) => <Card key={p.id} p={p} fields={fields} deals={deals} onOpen={() => onOpen(p)} />)}
          {list.length > n && <button className="linkish" onClick={() => setShown({ ...shown, [c.id]: n + PAGE })}>Show {list.length - n} more</button>}
        </Column>;
      })}</div>
      <DragOverlay>{active ? <div className="kcard pcard"><CardFace p={active} fields={fields} deals={deals} /></div> : null}</DragOverlay>
    </DndContext>
  );
}

interface Draft { id?: string; key: string; name: string; color: string }
export function EditBoard({ phases, projects, onDone }: { phases: Phase[]; projects: Project[]; onDone: () => void }) {
  const { can } = useMe(); const a = useAction();
  const [rows, setRows] = useState<Draft[]>(() => phases.map((c) => ({ id: c.id, key: c.id, name: c.name, color: c.color })));
  const [removed, setRemoved] = useState<string[]>([]);
  const add = (at: number) => setRows([...rows.slice(0, at), { key: `new-${Date.now()}`, name: '', color: PHASE_COLORS[rows.length % PHASE_COLORS.length]! }, ...rows.slice(at)]);
  const set = (key: string, p: Partial<Draft>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const save = () => a.run(async () => {
    // Right to left, so each new phase can be placed before the one that follows it.
    let beforeId: string | null = null; const next = [...rows];
    for (let i = next.length - 1; i >= 0; i--) {
      const r = next[i]!; const old = phases.find((c) => c.id === r.id);
      if (!old) { const made: Phase = await post<Phase>('/project-columns', { name: r.name.trim(), color: r.color, beforeId }); next[i] = { ...r, id: made.id }; setRows([...next]); }
      else if (old.name !== r.name.trim() || old.color !== r.color) await patch(`/project-columns/${r.id}`, { name: r.name.trim(), color: r.color });
      beforeId = next[i]!.id!;
    }
    for (const id of removed) await del(`/project-columns/${id}`);
    onDone();
  });
  return (<>
    <div className="bar"><h2 style={{ margin: 0, fontSize: 18 }}>Edit phases</h2><div className="grow" /><Button disabled={a.busy} onClick={onDone}>Cancel</Button>
      <Button variant="primary" busy={a.busy} disabled={rows.some((r) => !r.name.trim())} onClick={save}>Save changes</Button></div>
    <ErrorBox error={a.error} />
    <p className="muted">Phases can be renamed, recolored, inserted and, when empty, deleted. Existing phases keep their order.</p>
    <div className="editboard">{rows.map((r, i) => {
      const count = projects.filter((p) => p.columnId === r.id).length;
      return <div key={r.key} className="editcol">
        <button className="ins" title="Insert a phase here" aria-label="Insert a phase before" onClick={() => add(i)}><Icon name="plus" size={14} /></button>
        <div className="editbox" style={{ borderTopColor: r.color }}>
          <label className="cap" htmlFor={r.key}>Name</label><input id={r.key} value={r.name} maxLength={80} autoFocus={!r.id} onChange={(e) => set(r.key, { name: e.target.value })} />
          <div className="swatches">{PHASE_COLORS.map((c) => <button key={c} aria-label={`Color ${c}`} aria-pressed={r.color === c} className={r.color === c ? 'on' : ''} style={{ background: c }} onClick={() => set(r.key, { color: c })} />)}</div>
          {(!r.id || can('projects:delete')) && <button className="linkish danger" disabled={count > 0} onClick={() => { setRows(rows.filter((x) => x.key !== r.key)); if (r.id && phases.some((c) => c.id === r.id)) setRemoved([...removed, r.id]); }}>Delete phase</button>}
          {count > 0 && <div className="muted" style={{ fontSize: 12 }}>Has {count} project{count === 1 ? '' : 's'}</div>}
        </div>
      </div>;
    })}<button className="btn" onClick={() => add(rows.length)}><Icon name="plus" size={15} /> Phase</button></div>
  </>);
}
