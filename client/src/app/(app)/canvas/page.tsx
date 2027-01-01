'use client';
import { go } from '@/lib/nav';
import { ask } from '@/lib/feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, patch, type Page } from '@/lib/api/client';
import { IconAction, RowActions, Button, ErrorBox, Loading, Saving, dateTime } from '@/components/ui';
import { SubItem, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import { useDebounced } from '@/lib/hooks';
import { CanvasForm, FolderForm, folderTrail, folderTree } from '@/components/canvas/kit';
import type { Canvas, CanvasFolder } from '@shared/types/canvas';

export default function CanvasDrive() {
  const { can } = useMe();
  const [folders, setFolders] = useState<CanvasFolder[]>([]); 
  const [folderId, setFolderId] = useState<string | null>(null); const [archived, setArchived] = useState(false); const [ready, setReady] = useState(false);
  const [q, setQ] = useState(''); const [tag, setTag] = useState(''); const [view, setView] = useState<'grid' | 'list'>('grid');
  const [error, setError] = useState<unknown>(); const [folderLoading, setFolderLoading] = useState(true);
  const [canvasForm, setCanvasForm] = useState<{ canvas?: Canvas } | null>(null); const [folderForm, setFolderForm] = useState<{ folder?: CanvasFolder } | null>(null);
  const request = useRef(0);
  const dq = useDebounced(q); const search = dq.trim().length >= 2 ? dq.trim() : undefined;
  useCrumbs(archived ? 'Canvas archive' : 'Canvas');

  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    setFolderId(qs.get('folder')); setArchived(qs.get('section') === 'archive'); setView(localStorage.getItem('canvas.view') === 'list' ? 'list' : 'grid'); setReady(true);
  }, []);

  const list = usePages<Canvas>((cursor, limit) => (ready ? get<Page<Canvas>>('/canvases', { folderId: archived || search ? undefined : folderId ?? undefined, q: search, tag: tag || undefined, archived: archived || undefined, cursor, limit }) : Promise.resolve({ items: [] })), [ready, folderId, archived, search, tag]);
  const canvases = list.items; const loading = list.loading || folderLoading;
  const loadFolders = useCallback(async () => {
    const n = ++request.current; setFolderLoading(true);
    try {
      const f = await get<{ items: CanvasFolder[] }>('/canvas-folders');
      if (n !== request.current) return;
      setFolders(f.items); setError(undefined);
    } catch (e) { if (n === request.current) setError(e); } finally { if (n === request.current) setFolderLoading(false); }
  }, []);
  useEffect(() => { void loadFolders(); }, [loadFolders]);
  const load = async () => { await Promise.all([loadFolders(), list.reload()]); };

  const openFolder = (folder: string | null, archive = false) => {
    setFolderId(folder); setArchived(archive); setQ(''); setTag('');
    window.history.replaceState(null, '', archive ? '/canvas/?section=archive' : folder ? `/canvas/?folder=${folder}` : '/canvas/');
  };
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (id: string, fn: () => Promise<unknown>) => { setBusy(id); try { await fn(); await load(); } catch (e) { setError(e); } finally { setBusy(null); } };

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
        {can('canvas:delete') && <button onClick={async () => { close(); if (await ask(`Delete the folder "${f.name}"? It must be empty.`)) void act(f.id, async () => { await del(`/canvas-folders/${f.id}`); if (f.id === folderId) openFolder(f.parentId); }); }}><Icon name="trash" size={15} /> Delete folder</button>}
      </>}
    </Drop>
  );
  const canvasMenu = (c: Canvas) => (
    <Drop align="right" width={180} trigger={(t) => <button className="tbtn" aria-label={`${c.title} options`} onClick={t}><Icon name="more" size={16} /></button>}>
      {(close) => <>
        <a href={`/canvas/${c.id}/`}><Icon name="canvas" size={15} /> Open</a>
        {can('canvas:update') && <button onClick={() => { close(); setCanvasForm({ canvas: c }); }}><Icon name="pencil" size={15} /> Rename, move, tags</button>}
        {can('canvas:update') && <button onClick={() => { close(); void act(c.id, () => patch(`/canvases/${c.id}`, { isArchived: !c.isArchived })); }}><Icon name="archive" size={15} /> {c.isArchived ? 'Restore' : 'Archive'}</button>}
        {can('canvas:delete') && <button onClick={async () => { close(); if (await ask(`Delete "${c.title}"? This cannot be undone.`)) void act(c.id, () => del(`/canvases/${c.id}`)); }}><Icon name="trash" size={15} /> Delete</button>}
      </>}
    </Drop>
  );
  const tagChips = (c: Canvas) => c.tags.map((t) => <button key={t} className="chip cvtag" title={`Show canvases tagged ${t}`} onClick={() => setTag(t)}>{t}</button>);

  const nav = <>
    <div className="grp">Canvas</div>
    <SubItem icon="canvas" on={!archived && !folderId} onClick={() => openFolder(null)}>All canvases</SubItem>
    {folderTree(folders).map(({ folder, depth }) => <div key={folder.id} className="cvnav" style={{ paddingLeft: (depth + 1) * 14 }}>
      <SubItem icon="file" on={!archived && folder.id === folderId} onClick={() => openFolder(folder.id)}>{folder.name}</SubItem></div>)}
    <div className="grp">Stored</div>
    <SubItem icon="archive" on={archived} onClick={() => openFolder(null, true)}>Archive</SubItem>
  </>;

  return (
    <SubLayout nav={nav}>
      <div className="bar">
        {(here || !folderId) && <h1>{title}</h1>}<Saving on={!!busy} />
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
      {!archived && trail.length > 0 && <nav className="cvtrail" aria-label="Folder path"><button className="linkish" onClick={() => openFolder(null)}>All canvases</button>
        {trail.map((f) => <span key={f.id}> / <button className="linkish" onClick={() => openFolder(f.id)}>{f.name}</button></span>)}</nav>}
      {search && <p className="muted">Searching every folder.</p>}
      <ErrorBox error={error ?? list.error} />

      {children.length > 0 && <div className="cvfolders">{children.map((f) => <div key={f.id} className="cvfolder">
        <button className="cvopen" onClick={() => openFolder(f.id)}><Icon name="file" size={18} /><span>{f.name}</span></button>{folderMenu(f)}</div>)}</div>}

      {loading && !canvases.length ? <Loading />
        : canvases.length === 0 ? <div className="empty">{search || tag ? 'No canvases match.' : archived ? 'Nothing is archived.' : 'No canvases here yet.'}
          {!search && !tag && !archived && can('canvas:create') && <div><Button variant="primary" onClick={() => setCanvasForm({})}>Create a canvas</Button></div>}</div>
        : view === 'grid' ? <div className={`cvgrid updating ${loading && !busy ? 'on' : ''}`} aria-busy={loading}>{canvases.map((c) => <div key={c.id} className={`cvcard ${busy === c.id ? 'is-busy' : ''}`}>
          <a className="cvthumb" href={`/canvas/${c.id}/`} aria-label={`Open ${c.title}`}><Icon name="canvas" size={34} /></a>
          <div className="cvmeta"><a href={`/canvas/${c.id}/`}>{c.title}</a>{canvasMenu(c)}</div>
          <div className="muted">Updated {dateTime(c.updatedAt)}</div>
          {c.tags.length > 0 && <div className="chips">{tagChips(c)}</div>}
        </div>)}</div>
        : <div className={`tablewrap updating ${loading && !busy ? 'on' : ''}`} aria-busy={loading}><table className="table cards"><thead><tr><th>Title</th><th>Folder</th><th>Tags</th><th>Updated</th><th /></tr></thead><tbody>{canvases.map((c) => <tr key={c.id} className={busy === c.id ? 'is-busy' : ''}>
          <td data-label="Title"><a href={`/canvas/${c.id}/`}>{c.title}</a></td><td data-label="Folder">{folderName(c.folderId)}</td><td data-label="Tags">{c.tags.length > 0 && <div className="chips">{tagChips(c)}</div>}</td><td data-label="Updated">{dateTime(c.updatedAt)}</td>
          <td className="rowmenu"><RowActions><IconAction icon="eye" label={`View ${c.title}`} href={`/canvas/${c.id}/`} />
            {can('canvas:update') && <><IconAction icon="pencil" label={`Rename, move or tag ${c.title}`} onClick={() => setCanvasForm({ canvas: c })} /><IconAction icon="archive" label={`${c.isArchived ? 'Restore' : 'Archive'} ${c.title}`} disabled={!!busy} onClick={() => void act(c.id, () => patch(`/canvases/${c.id}`, { isArchived: !c.isArchived }))} /></>}
            {can('canvas:delete') && <IconAction danger icon="trash" label={`Delete ${c.title}`} disabled={!!busy} onClick={async () => { if (await ask(`Delete "${c.title}"? This cannot be undone.`)) void act(c.id, () => del(`/canvases/${c.id}`)); }} />}</RowActions></td></tr>)}</tbody></table></div>}
      <Pager {...list.pager} />

      {canvasForm && <CanvasForm canvas={canvasForm.canvas} folders={folders} folderId={folderId} onClose={() => setCanvasForm(null)}
        onSaved={(c) => { if (canvasForm.canvas) { setCanvasForm(null); void load(); } else go(`/canvas/${c.id}/`); }} />}
      {folderForm && <FolderForm folder={folderForm.folder} folders={folders} parentId={folderId} onClose={() => setFolderForm(null)} onSaved={() => { setFolderForm(null); void load(); }} />}
    </SubLayout>
  );
}
