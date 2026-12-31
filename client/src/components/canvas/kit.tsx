'use client';
import { useState } from 'react';
import { patch, post } from '@/lib/api/client';
import { Button, ErrorBox, Field, Modal, useAction } from '@/components/ui';
import type { Canvas, CanvasFolder } from '@shared/types/canvas';

/** Folders in tree order (parents before their children), each with its depth. `without` leaves out a folder and everything under it. */
export function folderTree(folders: CanvasFolder[], without?: string): { folder: CanvasFolder; depth: number }[] {
  const out: { folder: CanvasFolder; depth: number }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of folders.filter((f) => f.parentId === parentId)) {
      if (folder.id === without) continue;
      out.push({ folder, depth }); walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function folderTrail(folders: CanvasFolder[], id: string | null): CanvasFolder[] {
  const trail: CanvasFolder[] = [];
  for (let f = folders.find((x) => x.id === id); f && !trail.includes(f); f = folders.find((x) => x.id === f!.parentId)) trail.unshift(f);
  return trail;
}

export const parseTags = (s: string) => [...new Set(s.split(',').map((t) => t.trim()).filter(Boolean))];

function FolderSelect({ label, folders, value, without, onChange }: { label: string; folders: CanvasFolder[]; value: string | null; without?: string; onChange: (id: string | null) => void }) {
  return <Field label={label}><select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
    <option value="">All canvases (top level)</option>
    {folderTree(folders, without).map(({ folder, depth }) => <option key={folder.id} value={folder.id}>{'\u00a0\u00a0'.repeat(depth + 1)}{folder.name}</option>)}
  </select></Field>;
}

/** Create a canvas, or rename, move and retag an existing one. */
export function CanvasForm({ canvas, folders, folderId, onClose, onSaved }: {
  canvas?: Canvas; folders: CanvasFolder[]; folderId?: string | null; onClose: () => void; onSaved: (c: Canvas) => void;
}) {
  const a = useAction();
  const [title, setTitle] = useState(canvas?.title ?? ''); const [folder, setFolder] = useState(canvas ? canvas.folderId : folderId ?? null);
  const [tags, setTags] = useState(canvas?.tags.join(', ') ?? '');
  const list = parseTags(tags);
  const problem = list.length > 20 ? 'Use 20 tags or fewer.' : list.some((t) => t.length > 40) ? 'Each tag can be up to 40 characters.' : null;
  const save = () => a.run(async () => {
    const body = { title: title.trim(), folderId: folder, tags: list };
    onSaved(canvas ? await patch<Canvas>(`/canvases/${canvas.id}`, body) : await post<Canvas>('/canvases', body));
  });
  return (
    <Modal title={canvas ? 'Canvas details' : 'New canvas'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (title.trim() && !problem) void save(); }}>
        <Field label="Title"><input aria-label="Title" autoFocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
        <FolderSelect label="Folder" folders={folders} value={folder} onChange={setFolder} />
        <Field label="Tags (separated by commas)"><input aria-label="Tags" value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
        {problem && <div className="err">{problem}</div>}
        <ErrorBox error={a.error} />
        <div className="cvfoot"><Button onClick={onClose}>Cancel</Button><button type="submit" className="btn primary" disabled={a.busy || !title.trim() || !!problem}>Save</button></div>
      </form>
    </Modal>
  );
}

/** Create a folder, or rename and move an existing one. */
export function FolderForm({ folder, folders, parentId, onClose, onSaved }: {
  folder?: CanvasFolder; folders: CanvasFolder[]; parentId?: string | null; onClose: () => void; onSaved: () => void;
}) {
  const a = useAction();
  const [name, setName] = useState(folder?.name ?? ''); const [parent, setParent] = useState(folder ? folder.parentId : parentId ?? null);
  const save = () => a.run(async () => {
    if (folder) await patch(`/canvas-folders/${folder.id}`, { name: name.trim(), ...(parent !== folder.parentId ? { parentId: parent } : {}) });
    else await post('/canvas-folders', { name: name.trim(), parentId: parent });
    onSaved();
  });
  return (
    <Modal title={folder ? 'Edit folder' : 'New folder'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save(); }}>
        <Field label="Name"><input aria-label="Name" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
        <FolderSelect label="Inside" folders={folders} value={parent} without={folder?.id} onChange={setParent} />
        <ErrorBox error={a.error} />
        <div className="cvfoot"><Button onClick={onClose}>Cancel</Button><button type="submit" className="btn primary" disabled={a.busy || !name.trim()}>Save</button></div>
      </form>
    </Modal>
  );
}
