'use client';
import { useCallback, useEffect, useState } from 'react';
import { del, post } from '@/lib/api/client';
import { ErrorBox } from '@/components/ui';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { useMe } from '@/components/AppShell';
import { all, stamp, type Phase, type Project } from './kit';

export function Archive({ phases, onOpen, onChanged, tick }: { phases: Phase[]; onOpen: (p: Project) => void; onChanged: () => void; tick: number }) {
  const { can } = useMe();
  const [items, setItems] = useState<Project[]>(); const [error, setError] = useState<unknown>();
  const load = useCallback(async () => { try { setItems(await all<Project>('/projects/archived')); } catch (e) { setError(e); setItems([]); } }, []);
  useEffect(() => { void load(); }, [load, tick]);
  const run = async (fn: () => Promise<unknown>) => { try { setError(undefined); await fn(); } catch (e) { setError(e); } await load(); onChanged(); };
  return (<>
    <div className="bar"><h1>Archive</h1><div className="grow" /><span className="count"><b>{items?.length ?? 0} project{items?.length === 1 ? '' : 's'}</b></span></div>
    <ErrorBox error={error} />
    <div className="tablewrap"><table className="table acts">
      <thead><tr><th>Title</th><th>Phase</th><th>Client</th><th>Archive time</th><th className="rowmenu" /></tr></thead>
      <tbody>{items?.map((p) => <tr key={p.id}>
        <td><div className="cell-in"><button className="linkish plain" onClick={() => onOpen(p)}>{p.title}</button></div></td>
        <td>{phases.find((c) => c.id === p.columnId)?.name ?? 'Deleted phase'}</td><td>{p.clientName}</td><td>{p.archivedAt ? stamp(p.archivedAt) : ''}</td>
        <td className="rowmenu">{(can('projects:update') || can('projects:delete')) && <Drop align="right" width={220} trigger={(t) => <button className="tbtn" style={{ padding: 2 }} aria-label={`${p.title} options`} onClick={t}><Icon name="more" size={15} /></button>}>
          {(close) => <>
            {can('projects:update') && <><div className="cap">Unarchive into</div>{phases.map((c) => <button key={c.id} onClick={() => { close(); void run(() => post(`/projects/${p.id}/unarchive`, { columnId: c.id, version: p.version })); }}>{c.name}{c.id === p.columnId && <span className="muted">was here</span>}</button>)}</>}
            {can('projects:delete') && <><hr /><button onClick={() => { close(); if (confirm(`Delete "${p.title}" for good?`)) void run(() => del(`/projects/${p.id}`)); }}><Icon name="trash" size={15} /> Delete</button></>}
          </>}
        </Drop>}</td>
      </tr>)}</tbody>
    </table></div>
    {items?.length === 0 && <div className="empty">Nothing archived.</div>}
    {!items && <div className="empty">Loading…</div>}
  </>);
}
