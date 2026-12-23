'use client';
import { useCallback, useEffect, useState } from 'react';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { Button, DetailLink, Empty, ErrorBox, Loading, dateTime } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import type { Canvas, CanvasFolder } from '@shared/types/canvas';

export default function CanvasDrive() {
  const { can } = useMe();
  const [folders, setFolders] = useState<CanvasFolder[]>([]); const [canvases, setCanvases] = useState<Canvas[]>([]); const [folderId, setFolderId] = useState<string | null>(null);
  const [q, setQ] = useState(''); const [archived, setArchived] = useState(false); const [error, setError] = useState<unknown>(); const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try {
      setLoading(true);
      const [f, c] = await Promise.all([get<{ items: CanvasFolder[] }>('/canvas-folders'), get<Page<Canvas>>('/canvases', { folderId: folderId ?? undefined, q: q.length >= 2 ? q : undefined, archived: archived || undefined })]);
      setFolders(f.items); setCanvases(c.items); setError(undefined);
    } catch (e) { setError(e); } finally { setLoading(false); }
  }, [folderId, q, archived]);
  useEffect(() => { const t = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  const trail: CanvasFolder[] = []; for (let f = folders.find((x) => x.id === folderId); f; f = folders.find((x) => x.id === f!.parentId)) trail.unshift(f);
  const children = folders.filter((f) => f.parentId === folderId);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); } catch (e) { setError(e); } };
  return (
    <>
      <div className="bar"><h1>Canvas</h1>
        <nav aria-label="Folder path"><a href="#" onClick={(e) => { e.preventDefault(); setFolderId(null); }}>All canvases</a>{trail.map((f) => <span key={f.id}> / <a href="#" onClick={(e) => { e.preventDefault(); setFolderId(f.id); }}>{f.name}</a></span>)}</nav><div className="grow" />
        <input placeholder="Search canvases" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search canvases" />
        <label><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Archived</label>
        {can('canvas:write') && <><Button onClick={() => { const name = prompt('Folder name'); if (name?.trim()) void act(() => post('/canvas-folders', { name: name.trim(), parentId: folderId })); }}>+ Folder</Button>
          <Button variant="primary" onClick={() => { const title = prompt('Canvas title'); if (title?.trim()) void act(() => post('/canvases', { title: title.trim(), folderId })); }}>+ Canvas</Button></>}</div>
      <ErrorBox error={error} />
      {loading && !canvases.length ? <Loading /> : <>
        {!q && !archived && <div className="chips" style={{ marginBottom: 12 }}>{children.map((f) => <span key={f.id} className="chip" style={{ padding: '6px 10px' }}>
          <a href="#" onClick={(e) => { e.preventDefault(); setFolderId(f.id); }}>📁 {f.name}</a>
          {can('canvas:delete') && <button className="btn sm" aria-label={`Delete folder ${f.name}`} onClick={() => confirm(`Delete folder “${f.name}”? It must be empty.`) && act(() => del(`/canvas-folders/${f.id}`))}>✕</button>}</span>)}</div>}
        {canvases.length === 0 ? <Empty>No canvases here yet.</Empty> :
          <table className="table"><thead><tr><th>Title</th><th>Tags</th><th>Updated</th><th /></tr></thead><tbody>{canvases.map((c) => <tr key={c.id}>
            <td><DetailLink kind="canvas" id={c.id}>{c.title}</DetailLink></td><td>{c.tags.map((t) => <span key={t} className="chip">{t}</span>)}</td><td>{dateTime(c.updatedAt)}</td>
            <td className="actions">{can('canvas:write') && <Button small onClick={() => act(() => patch(`/canvases/${c.id}`, { isArchived: !c.isArchived }))}>{c.isArchived ? 'Restore' : 'Archive'}</Button>}
              {can('canvas:delete') && <Button small variant="danger" onClick={() => confirm(`Delete “${c.title}”?`) && act(() => del(`/canvases/${c.id}`))}>Delete</Button>}</td></tr>)}</tbody></table>}
      </>}
    </>
  );
}
