'use client';
import { go } from '@/lib/nav';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DndContext, DragOverlay, useDraggable, useDroppable, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { get, post, put } from '@/lib/api/client';
import { Avatar, Badge, Button, ErrorBox, SkeletonBoard, Updating, Field, Modal, dateOnly, activityDate, money, useAction } from '@/components/ui';
import { Pop, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { useRef_ } from '@/components/Ref';
import { RecordPicker } from '@/components/RecordPicker';
import { PipelineEditor } from '@/components/PipelineEditor';
import { ActivityModal } from '@/components/ActivityModal';
import { FilterBuilder, type FieldDef } from '@/components/FilterBuilder';
import { FilterMenu, type AdHoc } from '@/components/ListToolbar';
import { DealList, type DealStatus } from '@/components/deals/DealList';
import { useNames } from '@/components/deals/names';
import { Forecast } from '@/components/deals/Forecast';
import { notifyError } from '@/lib/feedback';
import { columnSteps, noDrag, useDragSensors } from '@/lib/drag';
import { currencyOptions } from '@/lib/currency';
import type { Deal } from '@shared/types/deal';
import type { Stage } from '@shared/types/pipeline';

type Card = Deal & { organization: { id: string; name: string } | null; owner: { id: string; name: string } | null; rotten: boolean; activityWarning: boolean };
interface Column { stage: Stage; deals: Card[]; nextCursor?: string; totals: { count: number; byCurrency: Record<string, number> } }
interface Board { pipeline: { id: string; name: string; stages: Stage[] }; columns: Column[]; closed?: { won: { deals: Card[] }; lost: { deals: Card[] } } }
type Sort = 'recent' | 'next' | 'value' | 'title';

const sumLabel = (t: Column['totals']) => Object.entries(t.byCurrency).map(([c, v]) => `${c}\u00a0${v.toLocaleString()}`).join(' + ');
const sorters: Record<Sort, (a: Card, b: Card) => number> = {
  recent: (a, b) => b.stageChangedAt.localeCompare(a.stageChangedAt), value: (a, b) => b.value.amount - a.value.amount, title: (a, b) => a.title.localeCompare(b.title),
  next: (a, b) => (a.nextActivityAt ?? '9').localeCompare(b.nextActivityAt ?? '9'),
};
const SORT_LABEL: Record<Sort, string> = { recent: 'Recently moved', next: 'Next activity', value: 'Deal value', title: 'Deal title' };
const CARD_FIELDS = [['organization', 'Organization'], ['contact', 'Contact person'], ['owner', 'Owner'], ['value', 'Value'], ['expectedCloseDate', 'Expected close date'], ['labels', 'Labels'], ['nextActivity', 'Next activity date']] as const;
type CardField = (typeof CARD_FIELDS)[number][0];
const DEFAULT_FIELDS: CardField[] = ['organization', 'contact', 'owner', 'value'];
const FILTER_FIELDS: FieldDef[] = [{ key: 'title', label: 'Title', type: 'text' }, { key: 'value.amount', label: 'Value', type: 'number' }, { key: 'value.currency', label: 'Currency', type: 'text' }, { key: 'probability', label: 'Probability', type: 'number' }];

let lastDragAt = 0;

function DealCard({ deal, overlay, fields, person, onSchedule }: { deal: Card; overlay?: boolean; fields: CardField[]; person?: string; onSchedule?: (d: Card) => void }) {
  const canMove = useMe().can('deals:update');
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: deal.id, data: { stageId: deal.stageId }, disabled: deal.status !== 'open' || !canMove });
  const { labels } = useRef_(); const has = (f: CardField) => fields.includes(f);
  const tags = has('labels') ? labels.filter((l) => deal.labelIds.includes(l.id)) : [];
  const who = [has('organization') ? deal.organization?.name : '', has('contact') ? person : ''].filter(Boolean).join(', ');
  const state = deal.status !== 'open' ? null : deal.rotten ? ['over', 'Rotting: no movement for too long'] : deal.activityWarning ? ['warn', 'No upcoming activity, or it is overdue'] : ['ok', 'Next activity is scheduled'];
  return (
    <div ref={overlay ? undefined : setNodeRef} {...(overlay ? {} : { ...attributes, ...listeners })} className="kcard" style={{ opacity: isDragging ? 0.4 : 1 }} role="link" tabIndex={0} aria-label={`Open deal ${deal.title}`}
      onKeyDown={(e) => { if (e.key === 'Enter') go(`/deals/${deal.id}/`); else (listeners?.onKeyDown as ((x: unknown) => void) | undefined)?.(e); }}
      onClick={() => { if (!isDragging && Date.now() - lastDragAt > 400) go(`/deals/${deal.id}/`); }}>
      <div style={{ minWidth: 0 }}>
        <div className="t">{deal.title}</div>
        {who && <div className="sub" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{who}</div>}
        {tags.length > 0 && <div style={{ marginTop: 4 }}>{tags.map((l) => <Badge key={l.id} color={l.color}>{l.name}</Badge>)}</div>}
        {(has('owner') || has('value')) && <div className="foot">{has('owner') && <Avatar name={deal.owner?.name} />}{has('value') && <b style={{ fontWeight: 600, color: '#55556a' }}>{money(deal.value)}</b>}</div>}
        {has('expectedCloseDate') && deal.expectedCloseDate && <div className="sub"><Icon name="flag" size={12} /> {dateOnly(deal.expectedCloseDate)}</div>}
        {has('nextActivity') && deal.nextActivityAt && <div className="sub"><Icon name="activities" size={12} /> {activityDate(deal.nextActivityAt)}</div>}
      </div>
      {state && <button className={`flag ${state[0]}`} title={state[1]} aria-label={`${state[1]}. Schedule an activity for ${deal.title}`} disabled={!onSchedule}
        {...noDrag} onClick={(e) => { e.stopPropagation(); onSchedule?.(deal); }}>
        {state[0] === 'warn' ? <Icon name="warning" size={15} /> : <Icon name="chevronRight" size={14} style={state[0] === 'over' ? { transform: 'rotate(180deg)' } : undefined} />}</button>}
    </div>
  );
}
function ColumnView({ col, cards, onMore, onAdd, fields, people, onSchedule }: { col: Column; cards: Card[]; onMore: () => Promise<void>; onAdd?: () => void; fields: CardField[]; people: Record<string, string>; onSchedule?: (d: Card) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: col.stage.id }); const [more, setMore] = useState(false);
  const sum = sumLabel(col.totals) || `${cards[0]?.value.currency ?? 'PKR'}\u00a00`;
  return (
    <div className={`col ${isOver ? 'over' : ''}`} ref={setNodeRef} aria-label={col.stage.name}>
      <div className="stagehead"><h3>{col.stage.name}</h3><div className="sub">{sum}{col.totals.count > 0 && ` · ${col.totals.count} deal${col.totals.count === 1 ? '' : 's'}`}</div></div>
      <div className="cbody">
        {cards.map((d) => <DealCard key={d.id} deal={d} fields={fields} person={d.contactId ? people[d.contactId] : undefined} onSchedule={onSchedule} />)}
        {col.nextCursor && <Button small busy={more} onClick={() => { setMore(true); void onMore().catch(notifyError).finally(() => setMore(false)); }}>Load more</Button>}
        {onAdd && <button className="add-card" onClick={onAdd} aria-label={`Add deal to ${col.stage.name}`}><Icon name="plus" size={20} /></button>}
      </div>
    </div>
  );
}

function CustomizeCards({ value, onClose, onSave }: { value: CardField[]; onClose: () => void; onSave: (f: CardField[]) => void }) {
  const [f, setF] = useState<CardField[]>(value);
  return (
    <Modal title="Customize deal cards" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>Choose what each card on the board shows under the deal title. This only changes your own view.</p>
      {CARD_FIELDS.map(([k, label]) => <label key={k} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0' }}><input type="checkbox" checked={f.includes(k)} onChange={(e) => setF(e.target.checked ? [...f, k] : f.filter((x) => x !== k))} />{label}</label>)}
      <div className="actions"><Button onClick={() => setF(DEFAULT_FIELDS)}>Reset</Button><div style={{ flex: 1 }} /><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onSave(f)}>Save</Button></div>
    </Modal>
  );
}

export default function Deals() {
  const { can } = useMe(); const { pipelines, users, labels, reload } = useRef_();
  useCrumbs('Deals');
  const visible = pipelines.filter((p) => p.isVisible);
  const [pipelineId, setPipelineId] = useState(''); const [board, setBoard] = useState<Board>(); const [error, setError] = useState<unknown>();
  const [sort, setSort] = useState<Sort>('next'); const [asc, setAsc] = useState(true); const [showClosed, setShowClosed] = useState(false); const [ownerId, setOwner] = useState(''); const [labelId, setLabel] = useState('');
  const [view, setView] = useState<'board' | 'list' | 'forecast'>('board'); const [active, setActive] = useState<Card | null>(null); const [form, setForm] = useState(false); const [editor, setEditor] = useState<string | false>(false);
  const [fields, setFields] = useState<CardField[]>(DEFAULT_FIELDS); const [customize, setCustomize] = useState(false);
  const [adhoc, setAdhoc] = useState<AdHoc | null>(null); const [savedId, setSaved] = useState(''); const [builder, setBuilder] = useState(false);
  const [listAll, setListAll] = useState(true); const [listCount, setListCount] = useState({ n: 0, more: false }); const [tick, setTick] = useState(0);
  const [status, setStatus] = useState<DealStatus>('open'); const [offset, setOffset] = useState(0); const [months, setMonths] = useState(4); const [stageId, setStageId] = useState<string>(); const [schedule, setSchedule] = useState<Deal | null>(null);
  const onCount = useCallback((n: number, more: boolean) => setListCount({ n, more }), []);
  const filter = adhoc ? JSON.stringify(adhoc) : undefined; const savedFilterId = savedId || undefined;
  const sensors = useDragSensors(columnSteps); const [loading, setLoading] = useState(true); const seq = useRef(0);
  useEffect(() => { const qn = new URLSearchParams(window.location.search).get('new'); if (qn === 'pipeline') setEditor('new'); else if (qn) setForm(true); const v = localStorage.getItem('deals.view'); const st = new URLSearchParams(window.location.search).get('status'); if (st === 'won' || st === 'lost' || st === 'all') { setStatus(st); setView('list'); } else setView(v === 'list' || v === 'forecast' ? v : 'board'); const n = Number(localStorage.getItem('deals.months')); if (n === 3 || n === 6) setMonths(n); }, []);
  useEffect(() => { get<{ lastPipelineId: string | null; sortBy: string | null; sortDirection: string | null; dealCardFields: string[] }>('/view-preferences/deals.board').then((p) => {
    if (p.sortBy && p.sortBy in sorters) setSort(p.sortBy as Sort); if (p.sortDirection === 'desc') setAsc(false);
    const fs = (p.dealCardFields ?? []).filter((x): x is CardField => CARD_FIELDS.some(([k]) => k === x)); if (fs.length) setFields(fs);
    setPipelineId((cur) => cur || (p.lastPipelineId && visible.some((x) => x.id === p.lastPipelineId) ? p.lastPipelineId : visible[0]?.id ?? ''));
  }).catch(() => setPipelineId((c) => c || visible[0]?.id || '')); }, []);                                                   
  const load = useCallback(async () => {
    if (!pipelineId) return;
    const mine = ++seq.current; setLoading(true);
    try { const next = await get<Board>('/deals/board', { pipelineId, showClosed: showClosed || undefined, ownerId, labelId, filter, savedFilterId }); if (mine !== seq.current) return; setBoard(next); setError(undefined); } catch (e) { if (mine === seq.current) setError(e); } finally { if (mine === seq.current) setLoading(false); }
  }, [pipelineId, showClosed, ownerId, labelId, filter, savedFilterId]);
  useEffect(() => { void load(); }, [load]);
  const remember = (p: Partial<{ lastPipelineId: string; sortBy: string; sortDirection: 'asc' | 'desc'; dealCardFields: string[] }>) => void put('/view-preferences/deals.board', p).catch(notifyError);
  const loadMore = async (col: Column) => {
    const r = await get<{ columns: Column[] }>('/deals/board', { pipelineId, stageId: col.stage.id, cursor: col.nextCursor, ownerId, labelId, filter, savedFilterId });
    const more = r.columns[0]; if (!more) return;
    setBoard((b) => b && { ...b, columns: b.columns.map((c) => (c.stage.id === col.stage.id ? { ...c, deals: [...c.deals, ...more.deals], nextCursor: more.nextCursor } : c)) });
  };
  const findCard = (id: string) => board?.columns.flatMap((c) => c.deals).find((d) => d.id === id) ?? null;
  const onDragEnd = async (e: DragEndEvent) => {
    setActive(null); lastDragAt = Date.now();
    const card = findCard(String(e.active.id)); const target = e.over ? String(e.over.id) : null;
    if (!card || !target || target === card.stageId || !board) return;
    const before = board;
    setBoard({ ...board, columns: board.columns.map((c) => ({ ...c, deals: c.stage.id === card.stageId ? c.deals.filter((d) => d.id !== card.id) : c.stage.id === target ? [{ ...card, stageId: target }, ...c.deals] : c.deals })) });              
    try { await post(`/deals/${card.id}/move`, { stageId: target }); await load(); } catch (err) { setBoard(before); setError(err); }
  };
  const sorted = useMemo(() => board?.columns.map((c) => { const cards = [...c.deals].sort(sorters[sort]); return { col: c, cards: asc ? cards : cards.reverse() }; }) ?? [], [board, sort, asc]);
  const list = view === 'list'; const forecast = view === 'forecast'; const allPipes = list && listAll;
  const total = list ? listCount.n : board?.columns.reduce((n, c) => n + c.totals.count, 0) ?? 0;
  const pipeName = allPipes ? 'All pipelines' : visible.find((p) => p.id === pipelineId)?.name ?? 'Pipeline';
  const filtering = !!(ownerId || labelId || adhoc || savedId);
  const people = useNames('contacts', board ? [...board.columns.flatMap((c) => c.deals), ...(board.closed ? [...board.closed.won.deals, ...board.closed.lost.deals] : [])].map((d) => d.contactId) : []);
  const clearFilters = () => { setOwner(''); setLabel(''); setAdhoc(null); setSaved(''); };
  const refresh = () => { setTick((n) => n + 1); void load(); };
  const onSchedule = can('activities:create') ? (d: Deal) => setSchedule(d) : undefined;
  const addDeal = (stage?: string) => { setStageId(stage); setForm(true); };
  const setV = (v: 'board' | 'list' | 'forecast') => { if (v !== 'list' && status !== 'open') pickStatus('open'); setView(v); localStorage.setItem('deals.view', v); };
  // Closed deals have no place on the board, so these open in the list. The address keeps the choice, so it can be shared and survives a refresh.
  const pickStatus = (s: DealStatus) => { if (s !== 'open' && view !== 'list') setView('list'); setStatus(s); window.history.replaceState(null, '', s === 'open' ? '/deals/' : `/deals/?status=${s}`); };
  const quickFilters = (
    <>
      <b>Show deals where</b>
      <select value={ownerId} onChange={(e) => setOwner(e.target.value)} aria-label="Owner"><option value="">Owner is anyone</option>{users.map((u) => <option key={u.id} value={u.id}>Owner is {u.name}</option>)}</select>
      <select value={labelId} onChange={(e) => setLabel(e.target.value)} aria-label="Label"><option value="">Any label</option>{labels.filter((l) => l.entityTypes.includes('deal')).map((l) => <option key={l.id} value={l.id}>Label is {l.name}</option>)}</select>
    </>
  );
  return (
    <>
      <div className="bar">
        <div className="seg" role="group" aria-label="View"><button className={view === 'board' ? 'on' : ''} aria-label="Board view" title="Pipeline" onClick={() => setV('board')}><Icon name="board" /></button>
          <button className={view === 'list' ? 'on' : ''} aria-label="List view" title="List" onClick={() => setV('list')}><Icon name="list" /></button>
          <button className={view === 'forecast' ? 'on' : ''} aria-label="Forecast view" title="Forecast" onClick={() => setV('forecast')}><Icon name="dollar" /></button>
</div>
        {can('deals:create') && <div className="split green"><Button variant="primary" onClick={() => addDeal()}><Icon name="plus" size={16} /> Deal</Button>
          <Pop trigger={(t) => <Button variant="primary" aria-label="More add options" onClick={t}><Icon name="chevronDown" size={14} /></Button>}>
            <button onClick={() => addDeal()}><Icon name="deals" size={16} /> Add deal</button>
            {can('pipelines:create') && <button onClick={() => setEditor('new')}><Icon name="board" size={16} /> Add pipeline</button>}
          </Pop></div>}
        <div className="grow" />
        {forecast ? <div className="monthnav" role="group" aria-label="Months">
          <button className="btn icon" aria-label="Back one page" onClick={() => setOffset(offset - months)}>«</button><button className="btn icon" aria-label="Previous month" onClick={() => setOffset(offset - 1)}>‹</button>
          <button className="btn" onClick={() => setOffset(0)}>Today</button><button className="btn icon" aria-label="Next month" onClick={() => setOffset(offset + 1)}>›</button><button className="btn icon" aria-label="Forward one page" onClick={() => setOffset(offset + months)}>»</button>
        </div> : <span className="count">{list && <button className="tbtn" style={{ padding: 2 }} onClick={refresh} aria-label="Refresh" title="Refresh"><Icon name="refresh" size={17} /></button>}{(list ? listCount.n < 0 : !board) ? '–' : total}{list && listCount.more ? '+' : ''} deal{total === 1 ? '' : 's'} <span className="muted" title={list ? 'Deals that match the filter' : 'Open deals in this pipeline that match the filter'}><Icon name="info" size={17} /></span></span>}
        <Pop trigger={(t) => <button className="btn" onClick={t} aria-label="Pipeline"><Icon name="board" size={16} /> {pipeName} <Icon name="chevronDown" size={14} /></button>}>
          <div style={{ minWidth: 280 }}>
            {list && <button onClick={() => setListAll(true)} style={{ justifyContent: 'space-between', fontWeight: listAll ? 600 : 400 }}>All pipelines{listAll && <Icon name="check" size={16} style={{ color: 'var(--link)' }} />}</button>}
            {visible.map((p) => { const on = !allPipes && p.id === pipelineId; return <button key={p.id} onClick={() => { setPipelineId(p.id); setListAll(false); remember({ lastPipelineId: p.id }); }} style={{ justifyContent: 'space-between', fontWeight: on ? 600 : 400 }}>{p.name}{on && <Icon name="check" size={16} style={{ color: 'var(--link)' }} />}</button>; })}
            <hr />
            {can('pipelines:update') && <button onClick={() => setEditor(pipelineId)}><Icon name="pencil" size={16} /> Edit pipeline, order and visibility</button>}
            <button onClick={() => setCustomize(true)}><span style={{ width: 16 }} />Customize deal cards</button>
            {can('pipelines:create') && <><hr /><button className="blue" onClick={() => setEditor('new')}><Icon name="plus" size={16} /> New pipeline</button></>}
          </div>
        </Pop>
        {can('pipelines:update') && !allPipes && <button className="btn icon" aria-label="Edit pipeline" title="Edit pipeline" onClick={() => setEditor(pipelineId)}><Icon name="pencil" size={16} /></button>}
        <FilterMenu entityType="deal" fields={FILTER_FIELDS} savedId={savedId} setSavedId={setSaved} adhoc={adhoc} setAdhoc={setAdhoc} quickActive={!!(ownerId || labelId)} onClearQuick={() => { setOwner(''); setLabel(''); }}>{quickFilters}</FilterMenu>
        {forecast && <Pop trigger={(t) => <button className="btn icon" aria-label="Forecast settings" title="Forecast settings" onClick={t}><Icon name="gear" size={16} /></button>}>
          {[3, 4, 6].map((n) => <button key={n} style={{ justifyContent: 'space-between' }} onClick={() => { setMonths(n); localStorage.setItem('deals.months', String(n)); }}>Show {n} months{n === months && <Icon name="check" size={16} style={{ color: 'var(--link)' }} />}</button>)}
        </Pop>}
        <Pop trigger={(t) => <button className="btn icon" aria-label="More" onClick={t}><Icon name="more" size={16} /></button>}>
          <button onClick={() => setCustomize(true)}>Customize deal cards</button>
          <button onClick={() => setV(view === 'board' ? 'list' : 'board')}>{view === 'board' ? 'Show as list' : 'Show as board'}</button>
        </Pop>
      </div>
      {!forecast && <div className="tabs" role="tablist" aria-label="Deals by status">{([['open', 'Open'], ['won', 'Won'], ['lost', 'Lost'], ['all', 'All deals']] as const).map(([k, l]) => {
        const on = list ? status === k : k === 'open'; return <button key={k} role="tab" aria-selected={on} className={on ? 'on' : ''} onClick={() => pickStatus(k)}>{l}</button>; })}</div>}
      {!forecast && <div className="bar" style={{ marginTop: -4 }}>
        <button className="tbtn" onClick={() => setBuilder(true)}><Icon name="filter" size={16} /> {adhoc ? `Conditions (${adhoc.conditions.length})` : 'Add condition'}</button>
        {filtering && <button className="linkish" onClick={clearFilters}>Clear</button>}
        {filtering && <span className="chips">{ownerId && <span className="chip">Owner: {users.find((u) => u.id === ownerId)?.name} <button className="tbtn" style={{ padding: 0 }} aria-label="Remove" onClick={() => setOwner('')}><Icon name="x" size={12} /></button></span>}{labelId && <span className="chip">Label: {labels.find((l) => l.id === labelId)?.name} <button className="tbtn" style={{ padding: 0 }} aria-label="Remove" onClick={() => setLabel('')}><Icon name="x" size={12} /></button></span>}</span>}
        <div className="grow" />
        {!list && <button className={`tbtn ${showClosed ? 'on' : ''}`} onClick={() => setShowClosed(!showClosed)}>{showClosed ? 'Hide closed deals' : 'Show closed deals'}</button>}
        {!list && <><button className="dir" aria-label={asc ? 'Ascending' : 'Descending'} title={asc ? 'Ascending' : 'Descending'} onClick={() => { setAsc(!asc); remember({ sortDirection: asc ? 'desc' : 'asc' }); }}><Icon name={asc ? 'arrowUp' : 'arrowDown'} size={16} /></button>
        <Pop trigger={(t) => <button className="sortpill" onClick={t}>Sort by: {SORT_LABEL[sort]} <Icon name="chevronDown" size={14} /></button>}>
          {(Object.keys(SORT_LABEL) as Sort[]).map((k) => <button key={k} onClick={() => { setSort(k); remember({ sortBy: k }); }} style={{ justifyContent: 'space-between' }}>{SORT_LABEL[k]}{k === sort && <Icon name="check" size={16} style={{ color: 'var(--link)' }} />}</button>)}
        </Pop></>}
      </div>}
      <ErrorBox error={error} />
      {visible.length === 0 && <div className="empty">No pipelines yet. {can('pipelines:create') && <Button onClick={() => setEditor('new')}>Create one</Button>}</div>}
      {forecast ? (
        <Forecast pipelineId={pipelineId} query={{ ownerId, labelId, filter, savedFilterId }} showLost={showClosed} offset={offset} months={months} tick={tick}
          renderCard={(d, person, overlay) => <DealCard deal={d} fields={fields} person={person} overlay={overlay} onSchedule={overlay ? undefined : onSchedule} />} />
      ) : view === 'board' ? (!board ? (!error && visible.length > 0 && <SkeletonBoard />) : <Updating on={loading && !active}>
        <DndContext sensors={sensors} onDragStart={(e: DragStartEvent) => setActive(findCard(String(e.active.id)))} onDragEnd={onDragEnd} onDragCancel={() => { setActive(null); lastDragAt = Date.now(); }}>
          <div className="board" tabIndex={0} role="region" aria-label="Deals by stage">{sorted.map(({ col, cards }, i) => <ColumnView key={col.stage.id} col={col} cards={cards} fields={fields} onMore={() => loadMore(col)} people={people} onSchedule={onSchedule} onAdd={can('deals:create') && (i === 0 || cards.length === 0) ? () => addDeal(col.stage.id) : undefined} />)}</div>
          <DragOverlay>{active ? <DealCard deal={active} fields={fields} person={active.contactId ? people[active.contactId] : undefined} overlay /> : null}</DragOverlay>
        </DndContext></Updating>
      ) : (
        <DealList pipelineId={listAll ? '' : pipelineId} query={{ ownerId, labelId, filter, savedFilterId }} status={status} tick={tick} onCount={onCount} onSchedule={(d) => setSchedule(d)} />
      )}
      {view === 'board' && board?.closed && (['won', 'lost'] as const).map((s) => <div key={s} style={{ marginTop: 16 }}><h3 style={{ marginBottom: 8 }}>{s === 'won' ? 'Won' : 'Lost'} deals</h3><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{board.closed![s].deals.map((d) => <div key={d.id} style={{ width: 260 }}><DealCard deal={d} fields={fields} person={d.contactId ? people[d.contactId] : undefined} /></div>)}{board.closed![s].deals.length === 0 && <span className="muted">None</span>}</div></div>)}
      {form && <DealForm pipelineId={pipelineId} initial={{ stageId }} onClose={() => setForm(false)} onSaved={() => { setForm(false); refresh(); }} />}
      {schedule && <ActivityModal defaults={{ dealId: schedule.id, contactId: schedule.contactId, organizationId: schedule.organizationId }} onClose={() => setSchedule(null)} onSaved={() => { setSchedule(null); refresh(); }} />}
      {builder && <FilterBuilder fields={FILTER_FIELDS} initial={adhoc ?? { match: 'all', conditions: [] }} onClose={() => setBuilder(false)} onApply={(f) => { setAdhoc(f); setSaved(''); }} />}
      {customize && <CustomizeCards value={fields} onClose={() => setCustomize(false)} onSave={(f) => { setFields(f.length ? f : DEFAULT_FIELDS); remember({ dealCardFields: f }); setCustomize(false); }} />}
      {editor && <PipelineEditor initialId={editor === 'new' ? undefined : editor} createNew={editor === 'new'} onClose={() => setEditor(false)} onChanged={(id) => { void reload(); if (id) { setPipelineId(id); remember({ lastPipelineId: id }); } void load(); }} />}
    </>
  );
}

export function DealForm({ pipelineId, initial, onClose, onSaved }: { pipelineId: string; initial?: { contact?: { id: string; name: string }; org?: { id: string; name: string }; stageId?: string }; onClose: () => void; onSaved: () => void }) {
  const { pipelines, channels } = useRef_(); const a = useAction();
  const [pid, setPid] = useState(pipelineId); const stages = pipelines.find((p) => p.id === pid)?.stages ?? [];
  const [f, setF] = useState({ title: '', amount: '', currency: 'PKR', stageId: initial?.stageId ?? stages[0]?.id ?? '', expectedCloseDate: '', sourceChannelId: '' });
  const [contact, setContact] = useState<{ id: string; name: string } | null>(initial?.contact ?? null); const [org, setOrg] = useState<{ id: string; name: string } | null>(initial?.org ?? null);
  useEffect(() => { if (!pid && pipelineId) setPid(pipelineId); }, [pid, pipelineId]); // the form can open before the pipelines have loaded
  useEffect(() => { setF((x) => (stages.some((s) => s.id === x.stageId) ? x : { ...x, stageId: stages[0]?.id ?? '' })); }, [pid, stages.length]);
  return (
    <Modal title="New deal" onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
      <RecordPicker label="Contact" kind="contacts" value={contact} onChange={setContact} /><RecordPicker label="Organization" kind="organizations" value={org} onChange={setOrg} />
      <div className="row"><Field label="Value"><input type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field><Field label="Currency"><select aria-label="Currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{currencyOptions(f.currency).map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select></Field></div>
      <div className="row"><Field label="Pipeline"><select value={pid} onChange={(e) => setPid(e.target.value)}>{pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Stage"><select value={f.stageId} onChange={(e) => setF({ ...f, stageId: e.target.value })}>{stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field></div>
      <div className="row"><Field label="Expected close"><input type="date" value={f.expectedCloseDate} onChange={(e) => setF({ ...f, expectedCloseDate: e.target.value })} /></Field>
        <Field label="Source channel"><select value={f.sourceChannelId} onChange={(e) => setF({ ...f, sourceChannelId: e.target.value })}><option value="">Pipeline default</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field></div>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.title.trim() || !f.stageId} onClick={() => a.run(async () => {
        await post('/deals', { title: f.title, pipelineId: pid, stageId: f.stageId, contactId: contact?.id ?? null, organizationId: org?.id ?? null, value: { amount: Number(f.amount || 0), currency: f.currency || 'PKR' }, expectedCloseDate: f.expectedCloseDate || null, sourceChannelId: f.sourceChannelId || null });
        onSaved();
      })}>Save</Button></div>
    </Modal>
  );
}
