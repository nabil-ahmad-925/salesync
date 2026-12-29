'use client';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, Handle, MiniMap, NodeResizer, Position, ReactFlow, ReactFlowProvider, type Connection, type Edge, type EdgeChangeset, type Node, type NodeChangeset, type NodeProps } from '@xyflow/react';
import { ApiError, get, patch, post } from '@/lib/api/client';
import { useRouteId } from '@/lib/hooks';
import { ulid } from '@/lib/ulid';
import { Button, ErrorBox, Loading } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import type { Canvas, CanvasEdge, CanvasNode } from '@shared/types/canvas';

type NodeData = { node: CanvasNode; readOnly: boolean; onText: (id: string, markdown: string) => void };
type FlowNode = Node<NodeData>;

function CanvasNodeView({ data, selected }: NodeProps<FlowNode>) {
  const n = data.node;
  return (
    <div className="card" style={{ width: '100%', height: '100%', overflow: 'auto', borderColor: n.color ?? undefined, background: n.color ? `${n.color}22` : undefined }}>
      <NodeResizer isVisible={selected && !data.readOnly} minWidth={120} minHeight={60} />
      <Handle type="target" position={Position.Left} /><Handle type="source" position={Position.Right} />
      {n.type === 'text' && <textarea className="nodrag" style={{ width: '100%', height: '100%', border: 0, resize: 'none', background: 'transparent' }} readOnly={data.readOnly} defaultValue={n.markdown} placeholder="Write Markdown…" onBlur={(e) => e.target.value !== n.markdown && data.onText(n.id, e.target.value)} />}
      {n.type === 'link' && <a className="nodrag" href={n.url} target="_blank" rel="noopener noreferrer">🔗 {n.url}</a>}
      {n.type === 'file' && <span>📎 File {n.fileId}</span>}
      {n.type === 'folder' && <span>📁 Folder</span>}
      {n.type === 'canvas' && <a className="nodrag" href={`/canvas/${n.targetCanvasId}/`}>🗂 Open canvas</a>}
    </div>
  );
}
const nodeTypes = { canvasNode: CanvasNodeView };

const toFlowNode = (n: CanvasNode, readOnly: boolean, onText: NodeData['onText']): FlowNode => ({ id: n.id, type: 'canvasNode', position: { x: n.x, y: n.y }, width: n.width, height: n.height, zIndex: n.zIndex, data: { node: n, readOnly, onText } });
const toFlowEdge = (e: CanvasEdge): Edge => ({ id: e.id, source: e.fromNodeId, target: e.toNodeId, label: e.label ?? undefined });

function Editor({ id }: { id: string }) {
  const { can } = useMe(); const readOnly = !can('canvas:write');
  const [canvas, setCanvas] = useState<Canvas | null>(null); const [nodes, setNodes] = useState<FlowNode[]>([]); const [edges, setEdges] = useState<Edge[]>([]);
  const [error, setError] = useState<unknown>(); const [status, setStatus] = useState<'saved' | 'saving' | 'unsaved'>('saved');
                                                                             
  const dirtyNodes = useRef(new Set<string>()); const dirtyEdges = useRef(new Set<string>()); const delNodes = useRef(new Set<string>()); const delEdges = useRef(new Set<string>());
  const versions = useRef(new Map<string, number>()); const timer = useRef<ReturnType<typeof setTimeout>>(undefined); const nodesRef = useRef<FlowNode[]>([]); const edgesRef = useRef<Edge[]>([]);
  nodesRef.current = nodes; edgesRef.current = edges;

  const markText = useRef<NodeData['onText']>(() => undefined);
  const load = useCallback(async () => {
    try {
      const r = await get<{ canvas: Canvas; nodes: CanvasNode[]; edges: CanvasEdge[] }>(`/canvases/${id}`);
      setCanvas(r.canvas); versions.current = new Map(r.nodes.map((n) => [n.id, n.version]));
      setNodes(r.nodes.map((n) => toFlowNode(n, readOnly, (i, m) => markText.current(i, m)))); setEdges(r.edges.map(toFlowEdge));
      dirtyNodes.current.clear(); dirtyEdges.current.clear(); delNodes.current.clear(); delEdges.current.clear(); setStatus('saved'); setError(undefined);
    } catch (e) { setError(e); }
  }, [id, readOnly]);
  useEffect(() => { void load(); }, [load]);

  const flush = useCallback(async () => {
    if (!dirtyNodes.current.size && !dirtyEdges.current.size && !delNodes.current.size && !delEdges.current.size) return;
    const upsertNodes = [...dirtyNodes.current].map((nid) => nodesRef.current.find((n) => n.id === nid)).filter((n): n is FlowNode => !!n).map((n) => {
      const d = n.data.node; const base = { id: n.id, x: Math.round(n.position.x), y: Math.round(n.position.y), width: Math.round(n.measured?.width ?? n.width ?? d.width), height: Math.round(n.measured?.height ?? n.height ?? d.height), zIndex: n.zIndex ?? 0, type: d.type };
      const extra = d.type === 'text' ? { markdown: d.markdown } : d.type === 'link' ? { url: d.url } : d.type === 'file' ? { fileId: d.fileId } : d.type === 'folder' ? { targetFolderId: d.targetFolderId } : { targetCanvasId: d.targetCanvasId };
      return { ...base, ...extra, ...(versions.current.has(n.id) ? { version: versions.current.get(n.id) } : {}) };
    });
    const upsertEdges = [...dirtyEdges.current].map((eid) => edgesRef.current.find((e) => e.id === eid)).filter((e): e is Edge => !!e).map((e) => ({ id: e.id, fromNodeId: e.source, toNodeId: e.target, label: typeof e.label === 'string' ? e.label : null }));
    const body = { upsertNodes, upsertEdges, deleteNodeIds: [...delNodes.current], deleteEdgeIds: [...delEdges.current] };
    dirtyNodes.current.clear(); dirtyEdges.current.clear(); delNodes.current.clear(); delEdges.current.clear(); setStatus('saving');
    try {
      const r = await post<{ nodes: CanvasNode[] }>(`/canvases/${id}/changes`, body);
      for (const n of r.nodes) versions.current.set(n.id, n.version);
      setStatus(dirtyNodes.current.size || dirtyEdges.current.size || delNodes.current.size ? 'unsaved' : 'saved');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) { setError(new Error('Someone else changed this canvas. Your last edit was not saved; the latest version has been loaded.')); await load(); }
      else { setError(e); for (const n of upsertNodes) dirtyNodes.current.add(n.id); for (const x of upsertEdges) dirtyEdges.current.add(x.id); body.deleteNodeIds.forEach((x) => delNodes.current.add(x)); body.deleteEdgeIds.forEach((x) => delEdges.current.add(x)); setStatus('unsaved'); }
    }
  }, [id, load]);
  const schedule = useCallback(() => { setStatus('unsaved'); clearTimeout(timer.current); timer.current = setTimeout(() => { void flush(); }, 1000); }, [flush]);
  useEffect(() => () => { clearTimeout(timer.current); void flush(); }, [flush]);
  useEffect(() => { const h = (e: BeforeUnloadEvent) => { if (status !== 'saved') e.preventDefault(); }; window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, [status]);

  markText.current = (nid, markdown) => { setNodes((ns) => ns.map((n) => (n.id === nid && n.data.node.type === 'text' ? { ...n, data: { ...n.data, node: { ...n.data.node, markdown } } } : n))); dirtyNodes.current.add(nid); schedule(); };

  const onNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    if (readOnly) return;
    setNodes((ns) => changes.applyTo(ns));
    for (const c of changes.toArray()) {
      if (c.type === 'remove') { delNodes.current.add(c.id); dirtyNodes.current.delete(c.id); schedule(); }
      else if ((c.type === 'position' && c.dragging === false) || (c.type === 'dimensions' && c.resizing === false)) { dirtyNodes.current.add(c.id); schedule(); }
    }
  }, [readOnly, schedule]);
  const onEdgesChange = useCallback((changes: EdgeChangeset) => {
    if (readOnly) return;
    setEdges((es) => changes.applyTo(es));
    for (const c of changes.toArray()) if (c.type === 'remove') { delEdges.current.add(c.id); dirtyEdges.current.delete(c.id); schedule(); }
  }, [readOnly, schedule]);
  const onConnect = useCallback((c: Connection) => {
    if (readOnly || !c.source || !c.target) return;
    const e: Edge = { id: ulid(), source: c.source, target: c.target }; setEdges((es) => [...es, e]); dirtyEdges.current.add(e.id); schedule();
  }, [readOnly, schedule]);

  const add = (kind: 'text' | 'link') => {
    let node: CanvasNode;
    const base = { id: ulid(), canvasId: id, x: 80 + nodesRef.current.length * 20, y: 80 + nodesRef.current.length * 20, width: 260, height: 140, zIndex: 0, color: null, version: 0 };
    if (kind === 'link') { const url = prompt('Link URL (https://…)'); if (!url) return; try { new URL(url); } catch { setError(new Error('That is not a valid URL')); return; } node = { ...base, type: 'link', url }; }
    else node = { ...base, type: 'text', markdown: '' };
    versions.current.delete(node.id);
    setNodes((ns) => [...ns, toFlowNode(node, false, (i, m) => markText.current(i, m))]); dirtyNodes.current.add(node.id); schedule();
  };
  const rename = async () => { const title = prompt('Canvas title', canvas?.title); if (title?.trim() && canvas) setCanvas(await patch<Canvas>(`/canvases/${id}`, { title: title.trim() })); };
  const saveViewport = useMemo(() => { let t: ReturnType<typeof setTimeout>; return (v: { x: number; y: number; zoom: number }) => { clearTimeout(t); t = setTimeout(() => { void patch(`/canvases/${id}`, { viewport: v }).catch(() => undefined); }, 1500); }; }, [id]);

  if (!canvas) return error ? <ErrorBox error={error} /> : <Loading />;
  return (
    <>
      <div className="bar"><a href="/canvas/">← Canvases</a><h1 style={{ margin: 0 }}>{canvas.title}</h1>{!readOnly && <Button small onClick={rename}>Rename</Button>}<div className="grow" />
        <span className="muted" aria-live="polite">{status === 'saved' ? 'All changes saved' : status === 'saving' ? 'Saving…' : 'Unsaved changes'}</span>
        {!readOnly && <><Button small onClick={() => add('text')}>+ Note</Button><Button small onClick={() => add('link')}>+ Link</Button><Button small variant="primary" onClick={() => flush()}>Save now</Button></>}</div>
      <ErrorBox error={error} />
      <div style={{ height: 'calc(100vh - 150px)', border: '1px solid #e5e7eb', borderRadius: 8 }}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} defaultViewport={canvas.viewport} onMoveEnd={(_, v) => saveViewport(v)} nodesDraggable={!readOnly} nodesConnectable={!readOnly} elementsSelectable fitView={false} deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}>
          <Background /><Controls /><MiniMap pannable zoomable />
        </ReactFlow>
      </div>
    </>
  );
}

export default function View() {
  const id = useRouteId();
  if (!id) return <Loading />;
  return <ReactFlowProvider><Editor id={id} /></ReactFlowProvider>;
}
