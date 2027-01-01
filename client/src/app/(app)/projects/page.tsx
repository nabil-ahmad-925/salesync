'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { localDay } from '@/lib/dates';
import { Button, ErrorBox, Loading, SkeletonBoard, Updating } from '@/components/ui';
import { SubItem, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Drop } from '@/components/ActivityKit';
import { FilterBuilder, type FieldDef } from '@/components/FilterBuilder';
import { Icon } from '@/components/icons';
import { useRef_ } from '@/components/Ref';
import { Archive } from '@/components/projects/Archive';
import { Board, CARD_FIELDS, EditBoard } from '@/components/projects/Board';
import { NewProject, ProjectDetail } from '@/components/projects/ProjectModals';
import { ProjectList } from '@/components/projects/ProjectList';
import { TaskPanel } from '@/components/projects/TaskPanel';
import { Tasks } from '@/components/projects/Tasks';
import { Timeline } from '@/components/projects/Timeline';
import { BOARD_NAME, ChooseFields, all, loadPhases, matches, shift, today, useDealNames, useVisible, type AdHoc, type Phase, type Project, type Task } from '@/components/projects/kit';

type Section = 'projects' | 'tasks' | 'archive';
type View = 'board' | 'timeline' | 'list';
type State = 'any' | 'open' | 'completed';
const STATES: [State, string][] = [['any', 'All projects'], ['open', 'Open projects'], ['completed', 'Completed projects']];
const FIELDS: FieldDef[] = [
  { key: 'title', label: 'Title', type: 'text' }, { key: 'description', label: 'Description', type: 'text' }, { key: 'client', label: 'Client', type: 'text' },
  { key: 'labels', label: 'Labels', type: 'text' }, { key: 'phase', label: 'Phase', type: 'text' }, { key: 'owner', label: 'Members', type: 'text' }, { key: 'deals', label: 'Deals', type: 'text' },
  { key: 'start', label: 'Start date', type: 'date' }, { key: 'end', label: 'End date', type: 'date' },
  { key: 'created', label: 'Project created', type: 'date' }, { key: 'completed', label: 'Completed on', type: 'date' },
];

const NONE: Project[] = [];

export default function ProjectsPage() {
  const { can, me } = useMe(); const { users } = useRef_();
  const [section, setSection] = useState<Section>('projects'); const [view, setView] = useState<View>('board');
  const [phases, setPhases] = useState<Phase[]>(); const [loaded, setProjects] = useState<Project[]>(); const projects = loaded ?? NONE; const [listed, setListed] = useState(0); const [ready, setReady] = useState(false); const [late, setLate] = useState<Record<string, number>>({});
  const [error, setError] = useState<unknown>(); const [tick, setTick] = useState(0);
  const [owner, setOwner] = useState('everyone'); const [state, setState] = useState<State>('any'); const [adhoc, setAdhoc] = useState<AdHoc | null>(null); const [builder, setBuilder] = useState(false);
  const [open, setOpen] = useState<Project | null>(null); const [adding, setAdding] = useState<{ columnId?: string } | null>(null); const [task, setTask] = useState<Task | null>(null);
  const [editing, setEditing] = useState(false); const [chooseCards, setChooseCards] = useState(false);
  const cards = useVisible('projects.card', CARD_FIELDS);
  useCrumbs(section === 'tasks' ? 'Tasks' : section === 'archive' ? 'Projects archive' : 'Projects');

  const [loading, setLoading] = useState(true);
  // The list reads its own pages. The board and the timeline draw every project, and tasks can be added to any.
  const needAll = section === 'tasks' || (section === 'projects' && view !== 'list');
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current; setLoading(true);
    try {
      const [ph, pr, overdue] = await Promise.all([loadPhases(), needAll ? all<Project>('/projects') : undefined, all<Task>('/project-tasks', { status: 'open', dueTo: shift(today(), -1) }).catch(() => [])]);
      if (mine !== turn.current) return;
      setPhases(ph); if (pr) setProjects(pr);
      setLate(overdue.reduce<Record<string, number>>((n, t) => ({ ...n, [t.projectId]: (n[t.projectId] ?? 0) + 1 }), {}));
      setError(undefined);
    } catch (e) { if (mine === turn.current) { setError(e); setPhases((x) => x ?? []); } } finally { if (mine === turn.current) setLoading(false); }
  }, [needAll]);
  const changed = useCallback(() => { setTick((n) => n + 1); return load(); }, [load]);
  useEffect(() => { if (ready) void load(); }, [load, ready]);
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search); const s = qs.get('section'); const v = qs.get('view') ?? localStorage.getItem('projects.view');
    if (s === 'tasks' || s === 'archive') setSection(s);
    if (v === 'timeline' || v === 'list' || v === 'board') setView(v);
    setReady(true);
  }, []);
  const go = (s: Section) => { setSection(s); setEditing(false); window.history.replaceState(null, '', s === 'projects' ? '/projects/' : `/projects/?section=${s}`); };
  const pickView = (v: View) => { setView(v); setEditing(false); localStorage.setItem('projects.view', v); };

  const deals = useDealNames(projects.flatMap((p) => p.linkedDealIds));
  const shown = useMemo(() => projects.filter((p) => (owner === 'everyone' || p.memberIds.includes(owner))
    && (state === 'any' || (state === 'completed') === !!p.completedOn)
    && (!adhoc || matches(adhoc, {
      title: p.title, description: p.summary, client: p.clientName, labels: p.tags, phase: phases?.find((c) => c.id === p.columnId)?.name,
      owner: p.memberIds.map((m) => users.find((u) => u.id === m)?.name ?? ''), deals: p.linkedDealIds.map((d) => deals[d] ?? ''),
      start: p.startDate, end: p.endDate, created: localDay(new Date(p.createdAt)), completed: p.completedOn,
    }))), [projects, owner, state, adhoc, phases, users, deals]);
  const ownerName = (id: string) => (id === 'everyone' ? 'Everyone' : id === me.user.id ? me.user.name : users.find((u) => u.id === id)?.name ?? 'Deactivated user');
  const filtered = owner !== 'everyone' || state !== 'any' || !!adhoc;
  const label = adhoc ? `Filter (${adhoc.conditions.length})` : state !== 'any' ? STATES.find((s) => s[0] === state)![1] : ownerName(owner);
  const canAdd = can('projects:create') && !!phases?.length;

  const nav = <>
    <div className="grp">Projects</div>
    <SubItem icon="projects" on={section === 'projects'} onClick={() => go('projects')}>Projects</SubItem>
    <SubItem icon="archive" on={section === 'archive'} onClick={() => go('archive')}>Archive</SubItem>
    <div className="grp">Tasks</div>
    <SubItem icon="check" on={section === 'tasks'} onClick={() => go('tasks')}>Tasks</SubItem>
  </>;

  return (
    <SubLayout nav={nav}>
      <ErrorBox error={error} />
      {!phases || (needAll && !loaded && !error) ? (section === 'projects' && view === 'board' ? <SkeletonBoard /> : <Loading />)
        : section === 'tasks' ? <Tasks projects={projects} phases={phases} onChanged={changed} onOpenProject={setOpen} />
        : section === 'archive' ? <Archive phases={phases} onOpen={setOpen} onChanged={changed} tick={tick} />
        : editing ? <EditBoard phases={phases} projects={projects} onDone={() => { setEditing(false); void changed(); }} />
        : <>
          <div className="bar">
            <div className="seg" role="group" aria-label="View">{([['board', 'board', 'Board view'], ['timeline', 'timeline', 'Timeline view'], ['list', 'list', 'List view']] as const).map(([v, icon, l]) =>
              <button key={v} className={view === v ? 'on' : ''} aria-label={l} title={l} aria-pressed={view === v} onClick={() => pickView(v)}><Icon name={icon} /></button>)}</div>
            {canAdd && <Button variant="primary" onClick={() => setAdding({})}><Icon name="plus" size={16} /> Project</Button>}
            <div className="grow" />
            <span className="count"><b>{view !== 'list' ? shown.length : listed} project{(view !== 'list' ? shown.length : listed) === 1 ? '' : 's'}</b></span>
            {view === 'board' && <span className="boardname" title="This is the only board">Board: {BOARD_NAME}</span>}
            {view === 'board' && can('projects:update') && <button className="btn icon" aria-label="Edit phases" title="Edit phases" onClick={() => setEditing(true)}><Icon name="pencil" size={16} /></button>}
            <Drop align="right" width={300} trigger={(t, o) => <button className={`btn ${filtered || o ? 'on' : ''}`} onClick={t}><Icon name="filter" size={16} /> <span className="flabel">{label}</span> <Icon name="chevronDown" size={14} /></button>}>
              {(close) => <FilterMenu owner={owner} state={state} adhoc={adhoc} close={close} onOwner={setOwner} onState={(s) => { setState(s); setAdhoc(null); }} onNew={() => setBuilder(true)} onClear={() => { setOwner('everyone'); setState('any'); setAdhoc(null); }} />}
            </Drop>
            {view === 'board' && <Drop align="right" width={240} trigger={(t) => <button className="btn icon" aria-label="More" onClick={t}><Icon name="more" size={16} /></button>}>
              {(close) => <button onClick={() => { setChooseCards(true); close(); }}><Icon name="gear" size={15} /> Customize project cards</button>}
            </Drop>}
          </div>
          {!!cards.error && <div className="err">Your card choice could not be saved.</div>}
          <Updating on={loading && needAll}>{phases.length === 0 ? (error ? null : <div className="empty">The board has no phases yet.{can('projects:create') && <div><Button variant="primary" onClick={() => setEditing(true)}>Add phases</Button></div>}</div>)
            : view === 'board' ? <Board phases={phases} projects={shown} fields={cards.visible} deals={deals} onOpen={setOpen} onNew={(columnId) => setAdding({ columnId })} onEdit={() => setEditing(true)} onChanged={changed} onError={setError} />
            : view === 'timeline' ? <Timeline projects={shown} onOpen={setOpen} onTask={setTask} />
            : <ProjectList owner={owner === 'everyone' ? undefined : owner} state={state === 'any' ? undefined : state} adhoc={adhoc} tick={tick} phases={phases} late={late} onCount={setListed} onOpen={setOpen} onChanged={changed} onError={setError} />}</Updating>
        </>}

      {phases && adding && <NewProject phases={phases} columnId={adding.columnId} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); changed(); }} />}
      {phases && open && <ProjectDetail key={open.id} project={open} phases={phases} projects={projects.some((p) => p.id === open.id) ? projects : [...projects, open]} onClose={() => setOpen(null)} onChanged={(saved) => { if (saved) setProjects((list) => list?.map((x) => (x.id === saved.id ? saved : x))); void changed(); }} />}
      {phases && task && <TaskPanel task={task} projects={projects} phases={phases} onClose={() => setTask(null)} onChanged={changed} onOpenProject={setOpen} />}
      {chooseCards && <ChooseFields title="Customize project cards" note="This applies only to your view." choices={CARD_FIELDS} visible={cards.visible} onSave={cards.save} onClose={() => setChooseCards(false)} />}
      {builder && <FilterBuilder fields={FIELDS} title="Project filter" initial={adhoc ?? { match: 'all', conditions: [{ field: 'title', operator: 'contains', value: '' }] }} onClose={() => setBuilder(false)} onApply={(f) => { setAdhoc(f); setState('any'); }} />}
    </SubLayout>
  );
}

function FilterMenu({ owner, state, adhoc, close, onOwner, onState, onNew, onClear }: {
  owner: string; state: State; adhoc: AdHoc | null; close: () => void; onOwner: (o: string) => void; onState: (s: State) => void; onNew: () => void; onClear: () => void;
}) {
  const { me } = useMe(); const { users } = useRef_();
  const [tab, setTab] = useState<'owners' | 'filters'>('owners'); const [q, setQ] = useState('');
  const has = (s: string) => s.toLowerCase().includes(q.toLowerCase());
  const tick = <Icon name="check" size={15} style={{ marginLeft: 'auto', color: 'var(--link)' }} />;
  return <>
    <input className="menu-search" placeholder="Search member or filter" aria-label="Search member or filter" value={q} onChange={(e) => setQ(e.target.value)} />
    <div className="ptabs"><button className={tab === 'owners' ? 'on' : ''} onClick={() => setTab('owners')}>Members</button><button className={tab === 'filters' ? 'on' : ''} onClick={() => setTab('filters')}>Filters</button></div>
    {tab === 'owners' ? <>
      {has('everyone') && <button onClick={() => { onOwner('everyone'); close(); }}>Everyone{owner === 'everyone' && tick}</button>}
      {[me.user, ...users.filter((u) => u.id !== me.user.id)].filter((u) => has(u.name)).map((u) => <button key={u.id} onClick={() => { onOwner(u.id); close(); }}>{u.name}{u.id === me.user.id && ' (you)'}{owner === u.id && tick}</button>)}
    </> : <>
      {STATES.filter(([, l]) => has(l)).map(([k, l]) => <button key={k} onClick={() => { onState(k); close(); }}>{l}{!adhoc && state === k && tick}</button>)}
      <hr /><button className="blue" onClick={() => { onNew(); close(); }}><Icon name="plus" size={15} /> {adhoc ? 'Edit filter' : 'Add new filter'}</button>
    </>}
    {(owner !== 'everyone' || state !== 'any' || adhoc) && <button onClick={() => { onClear(); close(); }}><Icon name="x" size={15} /> Clear filters</button>}
  </>;
}
