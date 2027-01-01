'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, patch, type Page } from '@/lib/api/client';
import { Button, ErrorBox, Loading, dateTime } from '@/components/ui';
import { SubItem, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { CanvasForm, FolderForm, folderTrail, folderTree } from '@/components/canvas/kit';
import type { Canvas, CanvasFolder } from '@shared/types/canvas';

export default function CanvasDrive() {
  const { can } = useMe();
  const [folders, setFolders] = useState<CanvasFolder[]>([]); const [canvases, setCanvases] = useState<Canvas[]>([]); const [cursor, setCursor] = useState<string>();
  const [folderId, setFolderId] = useState<string | null>(null); const [archived, setArchived] = useState(false); const [ready, setReady] = useState(false);
  const [q, setQ] = useState(''); const [tag, setTag] = useState(''); const [view, setView] = useState<'grid' | 'list'>('grid');
  const [error, setError] = useState<unknown>(); const [loading, setLoading] = useState(true);
  const [canvasForm, setCanvasForm] = useState<{ canvas?: Canvas } | null>(null); const [folderForm, setFolderForm] = useState<{ folder?: CanvasFolder } | null>(null);
  const request = useRef(0);
  const search = q.trim().length >= 2 ? q.trim() : undefined;
  useCrumbs(archived ? 'Canvas archive' : 'Canvas');

  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    setFolderId(qs.get('folder')); setArchived(qs.get('section') === 'archive'); setView(localStorage.getItem('canvas.view') === 'list' ? 'list' : 'grid'); setReady(true);
  }, []);

  // The archive and a search both look across every folder.
  const query = useCallback((next?: string) => get<Page<Canvas>>('/canvases', { folderId: archived || search ? undefined : folderId ?? undefined, q: search, tag: tag || undefined, archived: archived || undefined, cursor: next }), [folderId, archived, search, tag]);
  const load = useCallback(async () => {
    const n = ++request.current; setLoading(true);
    try {
      const [f, c] = await Promise.all([get<{ items: CanvasFolder[] }>('/canvas-folders'), query()]);
      if (n !== request.current) return;
      setFolders(f.items); setCanvases(c.items); setCursor(c.nextCursor); setError(undefined);
    } catch (e) { if (n === request.current) setError(e); } finally { if (n === request.current) setLoading(false); }
  }, [query]);
  useEffect(() => { if (!ready) return; const t = setTimeout(() => void load(), search ? 250 : 0); return () => clearTimeout(t); }, [load, ready, search]);

  const go = (folder: string | null, archive = false) => {
    setFolderId(folder); setArchived(archive); setQ(''); setTag(''); setCanvases([]); setCursor(undefined);
    window.history.replaceState(null, '', archive ? '/canvas/?section=archive' : folder ? `/canvas/?folder=${folder}` : '/canvas/');
  };
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); } catch (e) { setError(e); } };
  const more = async () => { try { const c = await query(cursor); setCanvases((x) => [...x, ...c.items]); setCursor(c.nextCursor); } catch (e) { setError(e); } };

  const here = folders.find((f) => f.id === folderId);
  const trail = folderTrail(folders, folderId);
  const children = archived || search || tag ? [] : folders.filter((f) => f.parentId === folderId);
  const tags = [...new Set([...canvases.flatMap((c) => c.tags), ...(tag ? [tag] : [])])].sort();
  const title = archived ? 'Archive' : here?.name ?? 'All canvases';
  const folderName = (id: string | null) => folders.find((f) => f.id === id)?.name ?? '–';

  const folderMenu = (f: CanvasFolder) => (can('canvas:update') || can('canvas:delete')) && (
    <Drop align="right" width={180} trigger={(t) => <button className="tbtn" aria-label={`${f.name} options`} onClick={t}><Icon name="more" size={16} /></button>}>
      {(close) => <>
        {can('canvas:update') && <button onClick={() => { close(); setFolderForm({ folder: f }); }}><Icon name="pencil" size={15} /> Rename or move</button>}
        {can('canvas:delete') && <button onClick={() => { close(); if (confirm(`Delete the folder "${f.name}"? It must be empty.`)) void act(async () => { await del(`/canvas-folders/${f.id}`); if (f.id === folderId) go(f.parentId); }); }}><Icon name="trash" size={15} /> Delete folder</button>}
      </>}
    </Drop>
  );
  const canvasMenu = (c: Canvas) => (
    <Drop align="right" width={180} trigger={(t) => <button className="tbtn" aria-label={`${c.title} options`} onClick={t}><Icon name="more" size={16} /></button>}>
      {(close) => <>
        <a href={`/canvas/${c.id}/`}><Icon name="canvas" size={15} /> Open</a>
        {can('canvas:update') && <button onClick={() => { close(); setCanvasForm({ canvas: c }); }}><Icon name="pencil" size={15} /> Rename, move, tags</button>}
        {can('canvas:update') && <button onClick={() => { close(); void act(() => patch(`/canvases/${c.id}`, { isArchived: !c.isArchived })); }}><Icon name="archive" size={15} /> {c.isArchived ? 'Restore' : 'Archive'}</button>}
        {can('canvas:delete') && <button onClick={() => { close(); if (confirm(`Delete "${c.title}"? This cannot be undone.`)) void act(() => del(`/canvases/${c.id}`)); }}><Icon name="trash" size={15} /> Delete</button>}
      </>}
    </Drop>
  );
  const tagChips = (c: Canvas) => c.tags.map((t) => <button key={t} className="chip cvtag" title={`Show canvases tagged ${t}`} onClick={() => setTag(t)}>{t}</button>);

  const nav = <>
    <div className="grp">Canvas</div>
    <SubItem icon="canvas" on={!archived && !folderId} onClick={() => go(null)}>All canvases</SubItem>
    {folderTree(folders).map(({ folder, depth }) => <div key={folder.id} className="cvnav" style={{ paddingLeft: (depth + 1) * 14 }}>
      <SubItem icon="file" on={!archived && folder.id === folderId} onClick={() => go(folder.id)}>{folder.name}</SubItem></div>)}
    <div className="grp">Stored</div>
    <SubItem icon="archive" on={archived} onClick={() => go(null, true)}>Archive</SubItem>
  </>;

  return (
    <SubLayout nav={nav}>
      <div className="narrow-nav seg"><button className={archived ? '' : 'on'} onClick={() => go(null)}>Canvases</button><button className={archived ? 'on' : ''} onClick={() => go(null, true)}>Archive</button></div>
      <div className="bar">
        <h1>{title}</h1>
        {!archived && can('canvas:create') && <><Button variant="primary" onClick={() => setCanvasForm({})}><Icon name="plus" size={16} /> Canvas</Button><Button onClick={() => setFolderForm({})}><Icon name="plus" size={16} /> Folder</Button></>}
        {here && !archived && folderMenu(here)}
        <div className="grow" />
        <input className="cvsearch" placeholder="Search by title" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search canvases" />
        <select aria-label="Filter by tag" value={tag} disabled={!tags.length} onChange={(e) => setTag(e.target.value)}>
          <option value="">All tags</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <div className="seg" role="group" aria-label="View">{([['grid', 'board', 'Card view'], ['list', 'list', 'List view']] as const).map(([v, icon, l]) =>
          <button key={v} className={view === v ? 'on' : ''} aria-label={l} title={l} aria-pressed={view === v} onClick={() => { setView(v); localStorage.setItem('canvas.view', v); }}><Icon name={icon} /></button>)}</div>
      </div>
      {!archived && trail.length > 0 && <nav className="cvtrail" aria-label="Folder path"><button className="linkish" onClick={() => go(null)}>All canvases</button>
        {trail.map((f) => <span key={f.id}> / <button className="linkish" onClick={() => go(f.id)}>{f.name}</button></span>)}</nav>}
      {search && <p className="muted">Searching every folder.</p>}
      <ErrorBox error={error} />

      {children.length > 0 && <div className="cvfolders">{children.map((f) => <div key={f.id} className="cvfolder">
        <button className="cvopen" onClick={() => go(f.id)}><Icon name="file" size={18} /><span>{f.name}</span></button>{folderMenu(f)}</div>)}</div>}

      {loading && !canvases.length ? <Loading />
        : canvases.length === 0 ? <div className="empty">{search || tag ? 'No canvases match.' : archived ? 'Nothing is archived.' : 'No canvases here yet.'}
          {!search && !tag && !archived && can('canvas:create') && <div><Button variant="primary" onClick={() => setCanvasForm({})}>Create a canvas</Button></div>}</div>
        : view === 'grid' ? <div className="cvgrid">{canvases.map((c) => <div key={c.id} className="cvcard">
          <a className="cvthumb" href={`/canvas/${c.id}/`} aria-label={`Open ${c.title}`}><Icon name="canvas" size={34} /></a>
          <div className="cvmeta"><a href={`/canvas/${c.id}/`}>{c.title}</a>{canvasMenu(c)}</div>
          <div className="muted">Updated {dateTime(c.updatedAt)}</div>
          {c.tags.length > 0 && <div className="chips">{tagChips(c)}</div>}
        </div>)}</div>
        : <div className="tablewrap"><table className="table"><thead><tr><th>Title</th><th>Folder</th><th>Tags</th><th>Updated</th><th /></tr></thead><tbody>{canvases.map((c) => <tr key={c.id}>
          <td><a href={`/canvas/${c.id}/`}>{c.title}</a></td><td>{folderName(c.folderId)}</td><td><div className="chips">{tagChips(c)}</div></td><td>{dateTime(c.updatedAt)}</td>
          <td className="rowmenu">{canvasMenu(c)}</td></tr>)}</tbody></table></div>}
      {cursor && <div style={{ marginTop: 12 }}><Button onClick={more}>Load more</Button></div>}

      {canvasForm && <CanvasForm canvas={canvasForm.canvas} folders={folders} folderId={folderId} onClose={() => setCanvasForm(null)}
        onSaved={(c) => { if (canvasForm.canvas) { setCanvasForm(null); void load(); } else window.location.href = `/canvas/${c.id}/`; }} />}
      {folderForm && <FolderForm folder={folderForm.folder} folders={folders} parentId={folderId} onClose={() => setFolderForm(null)} onSaved={() => { setFolderForm(null); void load(); }} />}
    </SubLayout>
  );
}
