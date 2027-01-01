'use client';
import { ask } from '@/lib/feedback';
import { useEffect, useState } from 'react';
import { del, get, post, type Page } from '@/lib/api/client';
import { IconAction, RowActions, ErrorBox, Loading } from '@/components/ui';
import { Drop } from '@/components/ActivityKit';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import { useMe } from '@/components/AppShell';
import { stamp, type Phase, type Project } from './kit';

export function Archive({ phases, onOpen, onChanged, tick }: { phases: Phase[]; onOpen: (p: Project) => void; onChanged: () => void; tick: number }) {
  const { can } = useMe();
  const [error, setError] = useState<unknown>();
  const list = usePages<Project>((cursor, limit) => get<Page<Project>>('/projects/archived', { cursor, limit }), []); const load = list.reload; const items = list.loading && !list.items.length ? null : list.items;
  useEffect(() => { if (tick) void load(); }, [tick]);
  const [going, setGoing] = useState<string | null>(null);
  const run = async (id: string, fn: () => Promise<unknown>) => { setGoing(id); let failed: unknown; try { setError(undefined); await fn(); } catch (e) { failed = e; } await load(); if (failed) setError(failed); setGoing(null); onChanged(); };
  return (<>
    <div className="bar"><div className="grow" /><span className="count"><b>{items ? list.seen : '–'}{list.more ? '+' : ''} project{list.seen === 1 ? '' : 's'}</b></span></div>
    <ErrorBox error={error ?? list.error} />
    <div className="tablewrap"><table className="table acts cards">
      <thead><tr><th>Title</th><th>Phase</th><th>Client</th><th>Archive time</th><th className="rowmenu" /></tr></thead>
      <tbody>{items?.map((p) => <tr key={p.id} className={going === p.id ? 'is-busy' : ''} aria-busy={going === p.id}>
        <td data-label="Title"><div className="cell-in"><button className="linkish plain" onClick={() => onOpen(p)}>{p.title}</button></div></td>
        <td data-label="Phase">{phases.find((c) => c.id === p.columnId)?.name ?? 'Deleted phase'}</td><td data-label="Client">{p.clientName}</td><td data-label="Archived">{p.archivedAt ? stamp(p.archivedAt) : ''}</td>
        <td className="rowmenu"><RowActions><IconAction icon="eye" label={`View ${p.title}`} onClick={() => onOpen(p)} />
          {can('projects:update') && <Drop align="right" width={220} trigger={(t) => <IconAction icon="archive" label={`Unarchive ${p.title}`} disabled={!!going} onClick={t} />}>
            {(close) => <><div className="cap">Unarchive into</div>{phases.map((c) => <button key={c.id} onClick={() => { close(); void run(p.id, () => post(`/projects/${p.id}/unarchive`, { columnId: c.id, version: p.version })); }}>{c.name}{c.id === p.columnId && <span className="muted">was here</span>}</button>)}</>}
          </Drop>}
          {can('projects:delete') && <IconAction danger icon="trash" label={`Delete ${p.title}`} disabled={!!going} onClick={async () => { if (await ask(`Delete "${p.title}" for good?`)) void run(p.id, () => del(`/projects/${p.id}`)); }} />}</RowActions></td>
      </tr>)}</tbody>
    </table></div>
    <Pager {...list.pager} />
    {items?.length === 0 && <div className="empty">Nothing archived.</div>}
    {!items && <Loading />}
  </>);
}
