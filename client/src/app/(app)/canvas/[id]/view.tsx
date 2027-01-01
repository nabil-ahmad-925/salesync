'use client';
import { beforeLeaving, go } from '@/lib/nav';
import { ask, notify, notifyError } from '@/lib/feedback';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, ConnectionMode, Controls, Handle, MarkerType, MiniMap, NodeResizer, NodeToolbar, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type EdgeChangeset, type Node, type NodeChangeset, type NodeProps } from '@xyflow/react';
import { ApiError, del, get, patch, post, uploadFile, type Page } from '@/lib/api/client';
import { useRouteId } from '@/lib/hooks';
import { webAddress } from '@/lib/problems';
import { ulid } from '@/lib/ulid';
import { Button, ErrorBox, Field, Loading, Modal, Saving, Spinner } from '@/components/ui';
import { useCrumbs, useMe } from '@/components/AppShell';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { CanvasForm, folderTree } from '@/components/canvas/kit';
import type { Canvas, CanvasEdge, CanvasFolder, CanvasNode } from '@shared/types/canvas';

interface NodeData extends Record<string, unknown> {
  node: CanvasNode; readOnly: boolean; folders: CanvasFolder[];
  change: (id: string, patch: Record<string, unknown>) => void; duplicate: (id: string) => void; remove: (id: string) => void; editLink: (id: string) => void;
}
type FlowNode = Node<NodeData>;
type Actions = Pick<NodeData, 'change' | 'duplicate' | 'remove' | 'editLink'>;

const COLORS: [string | null, string][] = [[null, 'No color'], ['#e5484d', 'Red'], ['#f5a623', 'Orange'], ['#e6c200', 'Yellow'], ['#2e9e5b', 'Green'], ['#3b73d9', 'Blue'], ['#8a5cd1', 'Purple']];
const SIDES = [['top', Position.Top], ['right', Position.Right], ['bottom', Position.Bottom], ['left', Position.Left]] as const;
type Side = (typeof SIDES)[number][0];

function FileBody({ id }: { id: string }) {
  const [file, setFile] = useState<{ url?: string; name: string }>();
  useEffect(() => { let live = true; get<{ url: string; name: string }>(`/files/${id}/download-url`).then((f) => live && setFile(f)).catch(() => live && setFile({ name: 'Unavailable file' })); return () => { live = false; }; }, [id]);
  return <div className="cvref"><Icon name="file" size={22} />{file?.url ? <a className="nodrag" href={file.url} target="_blank" rel="noopener noreferrer">{file.name}</a> : file ? <span>{file.name}</span> : <Loading small label="Loading file…" />}</div>;
}

function CanvasBody({ id }: { id: string }) {
  const [title, setTitle] = useState<string>();
  useEffect(() => { let live = true; get<{ canvas: Canvas }>(`/canvases/${id}`).then((r) => live && setTitle(r.canvas.title)).catch(() => live && setTitle('Deleted canvas')); return () => { live = false; }; }, [id]);
  return <div className="cvref"><Icon name="canvas" size={22} /><a className="nodrag" href={`/canvas/${id}/`}>{title ?? <span className="skel inline" />}</a></div>;
}

function CanvasNodeView({ data, selected }: NodeProps<FlowNode>) {
  const n = data.node;
  return (
    <>
      <NodeResizer isVisible={selected && !data.readOnly} minWidth={120} minHeight={60} />
      <NodeToolbar isVisible={selected && !data.readOnly} position={Position.Top}>
        <div className="cvtools">
          {COLORS.map(([c, label]) => <button key={label} className={`cvdot ${n.color === c ? 'on' : ''}`} style={{ background: c ?? '#fff' }} title={label} aria-label={label} onClick={() => data.change(n.id, { color: c })} />)}
          <span className="sep" />
          <button title="Bring to front" aria-label="Bring to front" onClick={() => data.change(n.id, { zIndex: n.zIndex + 1 })}><Icon name="arrowUp" size={15} /></button>
          <button title="Send backward" aria-label="Send backward" onClick={() => data.change(n.id, { zIndex: n.zIndex - 1 })}><Icon name="arrowDown" size={15} /></button>
          {n.type === 'link' && <button title="Edit link" aria-label="Edit link" onClick={() => data.editLink(n.id)}><Icon name="pencil" size={15} /></button>}
          <button onClick={() => data.duplicate(n.id)}>Duplicate</button>
          <button title="Delete" aria-label="Delete card" onClick={() => data.remove(n.id)}><Icon name="trash" size={15} /></button>
        </div>
      </NodeToolbar>
      <div className="cvnode" style={n.color ? { borderColor: n.color, background: `${n.color}1f` } : undefined}>
        {n.type === 'text' && <textarea className="nodrag nowheel" readOnly={data.readOnly} value={n.markdown} maxLength={100000} placeholder="Write a note…" aria-label="Note text" onChange={(e) => data.change(n.id, { markdown: e.target.value })} />}
        {n.type === 'link' && <div className="cvref"><Icon name="link" size={22} /><a className="nodrag" href={webAddress(n.url) ?? n.url} target="_blank" rel="noopener noreferrer">{webAddress(n.url) ?? n.url}</a></div>}
        {n.type === 'file' && <FileBody id={n.fileId} />}
        {n.type === 'folder' && <div className="cvref"><Icon name="file" size={22} /><a className="nodrag" href={`/canvas/?folder=${n.targetFolderId}`}>{data.folders.find((f) => f.id === n.targetFolderId)?.name ?? 'Deleted folder'}</a></div>}
        {n.type === 'canvas' && <CanvasBody id={n.targetCanvasId} />}
      </div>
      {SIDES.map(([side, position]) => <Handle key={side} id={side} type="source" position={position} />)}
    </>
  );
}
const nodeTypes = { canvasNode: CanvasNodeView };

const toFlowEdge = (e: CanvasEdge): Edge => ({ id: e.id, source: e.fromNodeId, target: e.toNodeId, sourceHandle: e.fromSide ?? 'right', targetHandle: e.toSide ?? 'left', label: e.label ?? undefined, markerEnd: { type: MarkerType.ArrowClosed } });

function LinkDialog({ url, onClose, onSave }: { url?: string; onClose: () => void; onSave: (url: string) => void }) {
  const [value, setValue] = useState(url ? webAddress(url) ?? '' : ''); const full = webAddress(value) ?? '';
  let ok = false;
  try { const u = new URL(full); ok = ['http:', 'https:'].includes(u.protocol) && (u.hostname.includes('.') || u.hostname === 'localhost'); } catch { /* not a URL yet */ }
  return <Modal title={url ? 'Edit link' : 'Add a link'} onClose={onClose}>
    <form onSubmit={(e) => { e.preventDefault(); if (ok) onSave(full); }}>
      <Field label="Web address"><input aria-label="Web address" autoFocus inputMode="url" placeholder="https://example.com" value={value} maxLength={2000} onChange={(e) => setValue(e.target.value)} /></Field>
      <div className="cvfoot"><Button onClick={onClose}>Cancel</Button><button type="submit" className="btn primary" disabled={!ok}>Save</button></div>
    </form>
  </Modal>;
}

function CanvasPicker({ self, onClose, onPick }: { self: string; onClose: () => void; onPick: (id: string) => void }) {
  const [q, setQ] = useState(''); const [items, setItems] = useState<Canvas[]>(); const [busy, setBusy] = useState(true); const [error, setError] = useState<unknown>();
  useEffect(() => {
    let live = true; setBusy(true);
    const t = setTimeout(() => { get<Page<Canvas>>('/canvases', { q: q.trim().length >= 2 ? q.trim() : undefined }).then((r) => { if (live) { setItems(r.items.filter((c) => c.id !== self)); setError(undefined); } }).catch((e) => live && setError(e)).finally(() => live && setBusy(false)); }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q, self]);
  return <Modal title="Add a canvas card" onClose={onClose}>
    <Field label="Search by title"><input aria-label="Search canvases" autoFocus value={q} onChange={(e) => setQ(e.target.value)} /></Field>
    <ErrorBox error={error} />
    {busy && <Loading small label={q.trim().length >= 2 ? 'Searching…' : 'Loading canvases…'} />}
    {!items || (busy && !items.length) ? null : !items.length ? <p className="muted">No canvases found. Without a search, only top-level canvases are listed.</p>
      : <div className="cvpick">{items.map((c) => <button key={c.id} onClick={() => onPick(c.id)}><Icon name="canvas" size={16} /> {c.title}</button>)}</div>}
  </Modal>;
}

type Dialog = { kind: 'link'; id?: string } | { kind: 'canvas' } | { kind: 'folder' } | { kind: 'details' } | null;

function Editor({ id }: { id: string }) {
  const { can } = useMe(); const readOnly = !can('canvas:update');
  const flow = useReactFlow();
  const [canvas, setCanvas] = useState<Canvas | null>(null); const [nodes, setNodes] = useState<FlowNode[]>([]); const [edges, setEdges] = useState<Edge[]>([]);
  const [folders, setFolders] = useState<CanvasFolder[]>([]); const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<unknown>(); const [status, setStatus] = useState<'saved' | 'saving' | 'unsaved'>('saved');
  const dirtyNodes = useRef(new Set<string>()); const dirtyEdges = useRef(new Set<string>()); const delNodes = useRef(new Set<string>()); const delEdges = useRef(new Set<string>());
  const versions = useRef(new Map<string, number>()); const timer = useRef<ReturnType<typeof setTimeout>>(undefined); const nodesRef = useRef<FlowNode[]>([]); const edgesRef = useRef<Edge[]>([]);
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const actions = useRef<Actions>({ change: () => undefined, duplicate: () => undefined, remove: () => undefined, editLink: () => undefined });
  const box = useRef<HTMLDivElement>(null); const picker = useRef<HTMLInputElement>(null);
  nodesRef.current = nodes; edgesRef.current = edges;

  const toFlowNode = useCallback((n: CanvasNode): FlowNode => ({
    id: n.id, type: 'canvasNode', position: { x: n.x, y: n.y }, width: n.width, height: n.height, zIndex: n.zIndex,
    data: {
      node: n, readOnly, folders: [],
      change: (i, p) => actions.current.change(i, p), duplicate: (i) => actions.current.duplicate(i), remove: (i) => actions.current.remove(i), editLink: (i) => actions.current.editLink(i),
    },
  }), [readOnly]);

  const load = useCallback(async () => {
    try {
      const [r, f] = await Promise.all([get<{ canvas: Canvas; nodes: CanvasNode[]; edges: CanvasEdge[] }>(`/canvases/${id}`), get<{ items: CanvasFolder[] }>('/canvas-folders')]);
      setCanvas(r.canvas); setFolders(f.items); versions.current = new Map(r.nodes.map((n) => [n.id, n.version]));
      setNodes(r.nodes.map(toFlowNode)); setEdges(r.edges.map(toFlowEdge));
      dirtyNodes.current.clear(); dirtyEdges.current.clear(); delNodes.current.clear(); delEdges.current.clear(); setStatus('saved');
    } catch (e) { setError(e); }
  }, [id, toFlowNode]);
  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!dirtyNodes.current.size && !dirtyEdges.current.size && !delNodes.current.size && !delEdges.current.size) return true;
    const upsertNodes = [...dirtyNodes.current].map((nid) => nodesRef.current.find((n) => n.id === nid)).filter((n): n is FlowNode => !!n).map((n) => {
      const d = n.data.node; const base = { id: n.id, x: Math.round(n.position.x), y: Math.round(n.position.y), width: Math.round(n.measured?.width ?? n.width ?? d.width), height: Math.round(n.measured?.height ?? n.height ?? d.height), zIndex: d.zIndex, color: d.color, type: d.type };
      const extra = d.type === 'text' ? { markdown: d.markdown } : d.type === 'link' ? { url: d.url } : d.type === 'file' ? { fileId: d.fileId } : d.type === 'folder' ? { targetFolderId: d.targetFolderId } : { targetCanvasId: d.targetCanvasId };
      return { ...base, ...extra, ...(versions.current.has(n.id) ? { version: versions.current.get(n.id) } : {}) };
    });
    const upsertEdges = [...dirtyEdges.current].map((eid) => edgesRef.current.find((e) => e.id === eid)).filter((e): e is Edge => !!e)
      .map((e) => ({ id: e.id, fromNodeId: e.source, toNodeId: e.target, fromSide: (e.sourceHandle ?? null) as Side | null, toSide: (e.targetHandle ?? null) as Side | null, label: typeof e.label === 'string' && e.label ? e.label : null }));
    const body = { upsertNodes, upsertEdges, deleteNodeIds: [...delNodes.current], deleteEdgeIds: [...delEdges.current] };
    dirtyNodes.current.clear(); dirtyEdges.current.clear(); delNodes.current.clear(); delEdges.current.clear(); setStatus('saving');
    try {
      const r = await post<{ nodes: CanvasNode[] }>(`/canvases/${id}/changes`, body);
      for (const n of r.nodes) versions.current.set(n.id, n.version);
      setStatus(dirtyNodes.current.size || dirtyEdges.current.size || delNodes.current.size || delEdges.current.size ? 'unsaved' : 'saved'); setError(undefined); return true;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) { await load(); setError(new Error('Someone else changed this canvas. Your last edit was not saved; the latest version has been loaded.')); }
      else { setError(e); for (const n of upsertNodes) dirtyNodes.current.add(n.id); for (const x of upsertEdges) dirtyEdges.current.add(x.id); body.deleteNodeIds.forEach((x) => delNodes.current.add(x)); body.deleteEdgeIds.forEach((x) => delEdges.current.add(x)); setStatus('unsaved'); }
      return false;
    }
  }, [id, load]);
  // One save at a time, so that each one sends the versions the previous one returned.
  const flush = useCallback(() => (saving.current = saving.current.then(save)), [save]);
  // Changes save by themselves, so there is often nothing left to send; it still has to answer the click.
  const saveNow = async () => { clearTimeout(timer.current); if (await flush()) notify('Canvas saved'); else notify('The canvas could not be saved.', 'bad'); };
  const schedule = useCallback(() => { setStatus('unsaved'); clearTimeout(timer.current); timer.current = setTimeout(() => { void flush(); }, 1000); }, [flush]);
  useEffect(() => () => { clearTimeout(timer.current); void flush(); }, [flush]);
  // Moving to another screen waits for the last save; if that fails, ask before losing the work.
  useEffect(() => beforeLeaving(async () => {
    clearTimeout(timer.current); await flush();
    const left = dirtyNodes.current.size + dirtyEdges.current.size + delNodes.current.size + delEdges.current.size;
    if (left && !await ask('Leave without saving? Your last changes to this canvas could not be saved.', 'Leave')) throw new Error('stayed');
  }), [flush]);
  useEffect(() => { const h = (e: BeforeUnloadEvent) => { if (status !== 'saved') e.preventDefault(); }; window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, [status]);

  const onNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    setNodes((ns) => changes.applyTo(ns));
    if (readOnly) return;
    for (const c of changes.toArray()) {
      if (c.type === 'remove') { delNodes.current.add(c.id); dirtyNodes.current.delete(c.id); schedule(); }
      else if ((c.type === 'position' && c.dragging === false) || (c.type === 'dimensions' && c.resizing === false)) { dirtyNodes.current.add(c.id); schedule(); }
    }
  }, [readOnly, schedule]);
  const onEdgesChange = useCallback((changes: EdgeChangeset) => {
    setEdges((es) => changes.applyTo(es));
    if (readOnly) return;
    for (const c of changes.toArray()) if (c.type === 'remove') { delEdges.current.add(c.id); dirtyEdges.current.delete(c.id); schedule(); }
  }, [readOnly, schedule]);
  const onConnect = useCallback((c: Connection) => {
    if (readOnly || !c.source || !c.target || c.source === c.target) return;
    const e: Edge = { id: ulid(), source: c.source, target: c.target, sourceHandle: c.sourceHandle, targetHandle: c.targetHandle, markerEnd: { type: MarkerType.ArrowClosed } };
    setEdges((es) => [...es, e]); dirtyEdges.current.add(e.id); schedule();
  }, [readOnly, schedule]);

  const insert = (node: CanvasNode) => { setNodes((ns) => [...ns, toFlowNode(node)]); dirtyNodes.current.add(node.id); setDialog(null); schedule(); };
  const fresh = () => {
    const r = box.current!.getBoundingClientRect(); const mid = flow.screenToFlowPosition({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); const step = (nodesRef.current.length % 6) * 24;
    return { id: ulid(), canvasId: id, x: Math.round(mid.x - 130 + step), y: Math.round(mid.y - 70 + step), width: 260, height: 140, zIndex: 0, color: null, version: 0 };
  };
  actions.current = {
    change: (nid, p) => {
      setNodes((ns) => ns.map((n) => { if (n.id !== nid) return n; const node = { ...n.data.node, ...p } as CanvasNode; return { ...n, zIndex: node.zIndex, data: { ...n.data, node } }; }));
      dirtyNodes.current.add(nid); schedule();
    },
    duplicate: (nid) => {
      const from = nodesRef.current.find((n) => n.id === nid); if (!from) return;
      setNodes((ns) => ns.map((n) => ({ ...n, selected: false })));
      insert({ ...from.data.node, id: ulid(), x: Math.round(from.position.x) + 30, y: Math.round(from.position.y) + 30, width: from.measured?.width ?? from.data.node.width, height: from.measured?.height ?? from.data.node.height, version: 0 });
    },
    remove: (nid) => void flow.deleteElements({ nodes: [{ id: nid }] }),
    editLink: (nid) => setDialog({ kind: 'link', id: nid }),
  };

  const [uploading, setUploading] = useState(false); const [working, setWorking] = useState(false);
  const upload = async (file?: File) => {
    if (!file) return;
    setUploading(true); try { const f = await uploadFile(file, undefined, { canvasId: id }); insert({ ...fresh(), type: 'file', fileId: f.id }); setError(undefined); } catch (e) { setError(e); } finally { setUploading(false); }
  };
  const label = (eid: string, value: string) => { setEdges((es) => es.map((e) => (e.id === eid ? { ...e, label: value || undefined } : e))); dirtyEdges.current.add(eid); schedule(); };
  const saveViewport = useMemo(() => { let t: ReturnType<typeof setTimeout>; return (v: { x: number; y: number; zoom: number }) => { clearTimeout(t); t = setTimeout(() => { void patch(`/canvases/${id}`, { viewport: v }).catch(notifyError); }, 1500); }; }, [id]);
  const shownNodes = useMemo(() => nodes.map((n) => ({ ...n, data: { ...n.data, folders } })), [nodes, folders]);
  const leave = async (fn: () => Promise<unknown>) => { setWorking(true); try { clearTimeout(timer.current); await flush(); await fn(); go('/canvas/'); } catch (e) { setError(e); } finally { setWorking(false); } };
  useCrumbs('Canvas', canvas?.title ?? '…');

  if (!canvas) return error ? <ErrorBox error={error} /> : <Loading />;
  const edge = edges.find((e) => e.selected);
  const link = dialog?.kind === 'link' && dialog.id ? nodes.find((n) => n.id === dialog.id)?.data.node : undefined;
  return (
    <>
      <div className="bar">
        <a href={canvas.folderId ? `/canvas/?folder=${canvas.folderId}` : '/canvas/'}>← Canvases</a>
        <h1 style={{ margin: 0 }}>{canvas.title}</h1>
        {canvas.isArchived && <span className="chip">Archived</span>}
        {canvas.tags.map((t) => <span key={t} className="chip">{t}</span>)}
        {!readOnly && <button className="tbtn" aria-label="Canvas details" title="Rename, move, tags" onClick={() => setDialog({ kind: 'details' })}><Icon name="pencil" size={15} /></button>}
        <div className="grow" />
        <span className="muted" aria-live="polite">{readOnly ? 'View only' : status === 'saved' ? 'All changes saved' : status === 'saving' ? <><Spinner size={13} /> Saving…</> : 'Unsaved changes'}</span><Saving on={working} />
        {!readOnly && <>
          <Button small onClick={() => insert({ ...fresh(), type: 'text', markdown: '' })}><Icon name="note" size={14} /> Note</Button>
          <Button small onClick={() => setDialog({ kind: 'link' })}><Icon name="link" size={14} /> Link</Button>
          {can('files:create') && <Button small busy={uploading} onClick={() => picker.current?.click()}><Icon name="file" size={14} /> File</Button>}
          <Button small onClick={() => setDialog({ kind: 'canvas' })}><Icon name="canvas" size={14} /> Canvas</Button>
          <Button small onClick={() => setDialog({ kind: 'folder' })}><Icon name="file" size={14} /> Folder</Button>
          <Button small variant="primary" busy={status === 'saving'} onClick={() => void saveNow()}>Save now</Button>
          <input ref={picker} type="file" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
        </>}
        {(!readOnly || can('canvas:delete')) && <Drop align="right" width={180} trigger={(t) => <button className="btn icon" aria-label="More" onClick={t}><Icon name="more" size={16} /></button>}>
          {(close) => <>
            {!readOnly && <button onClick={() => { close(); void leave(() => patch(`/canvases/${id}`, { isArchived: !canvas.isArchived })); }}><Icon name="archive" size={15} /> {canvas.isArchived ? 'Restore' : 'Archive'}</button>}
            {can('canvas:delete') && <button onClick={async () => { close(); if (await ask(`Delete "${canvas.title}"? This cannot be undone.`)) void leave(() => del(`/canvases/${id}`)); }}><Icon name="trash" size={15} /> Delete canvas</button>}
          </>}
        </Drop>}
      </div>
      <ErrorBox error={error} />
      <div ref={box} className="cvboard">
        {edge && !readOnly && <div className="cvedge">
          <input aria-label="Connection label" placeholder="Label this connection" maxLength={200} value={typeof edge.label === 'string' ? edge.label : ''} onChange={(e) => label(edge.id, e.target.value)} />
          <button className="tbtn" aria-label="Delete connection" title="Delete connection" onClick={() => void flow.deleteElements({ edges: [{ id: edge.id }] })}><Icon name="trash" size={15} /></button>
        </div>}
        <ReactFlow nodes={shownNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} connectionMode={ConnectionMode.Loose}
          defaultViewport={canvas.viewport} onMoveEnd={(_, v) => { if (!readOnly) saveViewport(v); }} nodesDraggable={!readOnly} nodesConnectable={!readOnly} elementsSelectable fitView={false} deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}>
          <Background /><Controls /><MiniMap pannable zoomable />
        </ReactFlow>
      </div>

      {dialog?.kind === 'link' && <LinkDialog url={link?.type === 'link' ? link.url : undefined} onClose={() => setDialog(null)}
        onSave={(url) => { if (dialog.id) { actions.current.change(dialog.id, { url }); setDialog(null); } else insert({ ...fresh(), type: 'link', url }); }} />}
      {dialog?.kind === 'canvas' && <CanvasPicker self={id} onClose={() => setDialog(null)} onPick={(target) => insert({ ...fresh(), type: 'canvas', targetCanvasId: target })} />}
      {dialog?.kind === 'folder' && <Modal title="Add a folder card" onClose={() => setDialog(null)}>
        {!folders.length ? <p className="muted">There are no folders yet.</p> : <div className="cvpick">{folderTree(folders).map(({ folder, depth }) =>
          <button key={folder.id} style={{ paddingLeft: 10 + depth * 18 }} onClick={() => insert({ ...fresh(), type: 'folder', targetFolderId: folder.id })}><Icon name="file" size={16} /> {folder.name}</button>)}</div>}
      </Modal>}
      {dialog?.kind === 'details' && <CanvasForm canvas={canvas} folders={folders} onClose={() => setDialog(null)} onSaved={(c) => { setCanvas(c); setDialog(null); }} />}
    </>
  );
}

export default function View() {
  const id = useRouteId();
  if (!id) return <Loading />;
  return <ReactFlowProvider><Editor id={id} /></ReactFlowProvider>;
}
