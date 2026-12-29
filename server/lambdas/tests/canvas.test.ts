import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());

import { call, createTables, dropTables, makeUser, scanAll, type TestUser } from './helpers';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { handler as canvas } from '../src/handlers/canvas';
import { canvasFolderRepo, canvasRepo, fileRepo } from '../src/shared/db/repos';
import { transact } from '../src/shared/db/tx';
import { cleanupDeletedCanvases, cleanupMarkerItem } from '../src/shared/domain/canvas-cleanup';
import { emptyLinks } from '../src/shared/types/primitives';
import { doc, tables } from '../src/shared/db/client';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { backfillFolderCounts, ensureFolderCounts } from '../src/shared/domain/canvas-folder-counts';
import { newId, nowIso } from '../src/shared/db/util';

let admin: TestUser; let rep: TestUser; let viewer: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); rep = await makeUser('rep'); viewer = await makeUser('viewer'); });
afterAll(dropTables);

const post = (path: string, body: unknown, as = admin) => call(canvas, as, 'POST', path, body);
const mkCanvas = async (title = 'Board', extra: object = {}) => (await post('/canvases', { title, ...extra })).body;
const mkFolder = async (name: string, parentId: string | null = null) => (await post('/canvas-folders', { name, parentId })).body;
const changes = (canvasId: string, body: object) => post(`/canvases/${canvasId}/changes`, body);
const open = async (canvasId: string) => (await call(canvas, admin, 'GET', `/canvases/${canvasId}`)).body;
const text = (id = newId(), extra: object = {}) => ({ id, type: 'text', x: 0, y: 0, markdown: 'hi', ...extra });
const titles = async (query: Record<string, string>) => (await call(canvas, admin, 'GET', '/canvases', undefined, query)).body.items.map((c: any) => c.title).sort();
const eventsOf = async (entityId: string) => (await scanAll(tables.events)).filter((e) => e.entityId === entityId).sort((a, b) => a.sk.localeCompare(b.sk));
const inTenant = <T>(fn: () => Promise<T>) => runWithTenant('test-tenant', fn);
const mkFile = async () => inTenant(async () => fileRepo.create({ id: newId(), name: 'a.txt', mimeType: 'text/plain', sizeBytes: 1, s3Key: 'files/x/a.txt', links: emptyLinks(), canvasId: null, projectId: null, uploadedBy: admin.user.id, createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null }));

describe('canvas ownership of graph mutations', () => {
  it('never lets one canvas change or delete another canvas\'s nodes and edges', async () => {
    const a = await mkCanvas('A'); const b = await mkCanvas('B');
    const [n1, n2, e1] = [newId(), newId(), newId()];
    await changes(a.id, { upsertNodes: [text(n1), text(n2)], upsertEdges: [{ id: e1, fromNodeId: n1, toNodeId: n2 }] });
    const before = await open(a.id);

    // updating A's node through B's route (version means "update") is a not-found
    const upd = await changes(b.id, { upsertNodes: [{ id: n1, version: 0, x: 999 }] });
    expect(upd.status).toBe(404);
    // payload that names another canvas is rejected instead of being silently rewritten
    expect((await changes(b.id, { upsertNodes: [text(newId(), { canvasId: a.id })] })).status).toBe(400);
    expect((await changes(b.id, { upsertEdges: [{ id: newId(), canvasId: a.id, fromNodeId: n1, toNodeId: n2 }] })).status).toBe(400);
    // an edge between A's nodes cannot be created from B
    expect((await changes(b.id, { upsertEdges: [{ id: newId(), fromNodeId: n1, toNodeId: n2 }] })).status).toBe(400);
    // deleting A's node/edge ids through B deletes nothing and reports nothing
    const del = await changes(b.id, { deleteNodeIds: [n1], deleteEdgeIds: [e1] });
    expect(del.status).toBe(200); expect(del.body.deletedNodeIds).toEqual([]); expect(del.body.deletedEdgeIds).toEqual([]);

    const after = await open(a.id);
    expect(after.nodes).toEqual(before.nodes); expect(after.edges).toEqual(before.edges);
    const bOpen = await open(b.id);
    expect(bOpen.nodes).toHaveLength(0); expect(bOpen.edges).toHaveLength(0);
  });

  it('scopes cascade-deleted edges to the canvas and keeps deleting attached edges', async () => {
    const a = await mkCanvas('A'); const b = await mkCanvas('B');
    const [n1, n2] = [newId(), newId()]; const [ea, eb] = [newId(), newId()];
    for (const c of [a, b]) await changes(c.id, { upsertNodes: [text(n1), text(n2)] }); // same ids, independent rows
    await changes(a.id, { upsertEdges: [{ id: ea, fromNodeId: n1, toNodeId: n2 }] });
    await changes(b.id, { upsertEdges: [{ id: eb, fromNodeId: n1, toNodeId: n2 }] });
    const res = await changes(a.id, { deleteNodeIds: [n1] });
    expect(res.body.deletedEdgeIds).toEqual([ea]);
    expect((await open(a.id)).edges).toHaveLength(0);
    const bOpen = await open(b.id);
    expect(bOpen.nodes).toHaveLength(2); expect(bOpen.edges.map((e: any) => e.id)).toEqual([eb]);
  });

  it('rejects ambiguous requests and surfaces malformed nodes as 400, not 500', async () => {
    const a = await mkCanvas('A'); const n = newId();
    expect((await changes(a.id, { upsertNodes: [text(n), text(n)] })).status).toBe(400);
    expect((await changes(a.id, { upsertNodes: [text(n)], deleteNodeIds: [n] })).status).toBe(400);
    expect((await changes(a.id, { upsertNodes: [{ id: newId(), type: 'link', x: 0, y: 0, url: 'nope' }] })).status).toBe(400);
    expect((await changes(a.id, { upsertNodes: [{ id: newId(), type: 'file', x: 0, y: 0 }] })).status).toBe(400);
    expect((await changes(a.id, { upsertNodes: [text()] })).status).toBe(200);
    expect((await call(canvas, viewer, 'POST', `/canvases/${a.id}/changes`, { upsertNodes: [] })).status).toBe(403);
  });
});

describe('canvas deletion', () => {
  it('makes the canvas, its nodes and its edges inaccessible and not listed or searchable', async () => {
    const c = await mkCanvas('Doomed playbook'); const [n1, n2] = [newId(), newId()];
    await changes(c.id, { upsertNodes: [text(n1), text(n2)], upsertEdges: [{ id: newId(), fromNodeId: n1, toNodeId: n2 }] });
    expect((await call(canvas, admin, 'DELETE', `/canvases/${c.id}`)).status).toBe(200);
    expect((await call(canvas, admin, 'GET', `/canvases/${c.id}`)).status).toBe(404);
    expect((await changes(c.id, { upsertNodes: [text()] })).status).toBe(404);
    expect((await changes(c.id, { deleteNodeIds: [n1] })).status).toBe(404);
    expect((await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { title: 'back' })).status).toBe(404);
    expect((await call(canvas, admin, 'DELETE', `/canvases/${c.id}`)).status).toBe(404);
    expect(await titles({})).not.toContain('Doomed playbook');
    expect(await titles({ q: 'doomed' })).toEqual([]);
    expect(await titles({ archived: 'true' })).not.toContain('Doomed playbook');
    expect((await eventsOf(c.id)).map((e) => e.type)).toEqual(['created', 'updated', 'deleted']);
  });

  it('refuses a /changes write that raced with the delete (live-canvas guard in the transaction)', async () => {
    const c = await mkCanvas('Racy'); const n = newId();
    await changes(c.id, { upsertNodes: [text(n)] });
    const stale = await inTenant(() => canvasRepo.require(c.id));
    expect((await call(canvas, admin, 'DELETE', `/canvases/${c.id}`)).status).toBe(200);
    // the request read the canvas just before the delete committed
    const spy = vi.spyOn(canvasRepo, 'require').mockResolvedValueOnce(stale);
    const res = await changes(c.id, { upsertNodes: [text(newId())], viewport: { x: 1, y: 1, zoom: 2 } });
    spy.mockRestore();
    expect(res.status).toBe(404);
    const spy2 = vi.spyOn(canvasRepo, 'require').mockResolvedValueOnce(stale);
    expect((await changes(c.id, { upsertNodes: [text(newId())] })).status).toBe(404);
    spy2.mockRestore();
    const rows = (await scanAll(tables.canvases)).filter((r) => r.sk?.includes(`CANVAS#${c.id}#NODE#`));
    expect(rows).toHaveLength(1); // only the node saved before the delete
    expect((await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { title: 'x' })).status).toBe(404);
  });
});

describe('references and folders', () => {
  it('validates fileId, targetFolderId and targetCanvasId on create and on change', async () => {
    const c = await mkCanvas('Refs'); const other = await mkCanvas('Other'); const folder = await mkFolder('F'); const file = await mkFile();
    const ghost = newId();
    expect((await changes(c.id, { upsertNodes: [{ id: newId(), type: 'file', x: 0, y: 0, fileId: ghost }] })).status).toBe(404);
    expect((await changes(c.id, { upsertNodes: [{ id: newId(), type: 'folder', x: 0, y: 0, targetFolderId: ghost }] })).status).toBe(404);
    expect((await changes(c.id, { upsertNodes: [{ id: newId(), type: 'canvas', x: 0, y: 0, targetCanvasId: ghost }] })).status).toBe(404);
    expect((await open(c.id)).nodes).toHaveLength(0);

    const [nf, nd, nc] = [newId(), newId(), newId()];
    const ok = await changes(c.id, { upsertNodes: [
      { id: nf, type: 'file', x: 0, y: 0, fileId: file.id }, { id: nd, type: 'folder', x: 0, y: 0, targetFolderId: folder.id }, { id: nc, type: 'canvas', x: 0, y: 0, targetCanvasId: other.id },
    ] });
    expect(ok.status).toBe(200);
    // re-pointing an existing node to a missing target is rejected, and the node is unchanged
    expect((await changes(c.id, { upsertNodes: [{ id: nf, version: 0, fileId: ghost }] })).status).toBe(404);
    expect((await open(c.id)).nodes.find((n: any) => n.id === nf).fileId).toBe(file.id);
    // a soft-deleted target is also invalid for new references, but existing nodes keep saving
    await call(canvas, admin, 'DELETE', `/canvases/${other.id}`);
    expect((await changes(c.id, { upsertNodes: [{ id: nc, version: 0, x: 5 }] })).status).toBe(200);
    expect((await changes(c.id, { upsertNodes: [{ id: newId(), type: 'canvas', x: 0, y: 0, targetCanvasId: other.id }] })).status).toBe(404);
    // changing a node's type to a reference type validates the new reference
    expect((await changes(c.id, { upsertNodes: [{ id: nd, version: 0, type: 'canvas', targetCanvasId: other.id }] })).status).toBe(404);
  });

  it('validates parent folders, rejects self-parenting and cycles, and keeps null = root', async () => {
    const root = await mkFolder('root'); const child = await mkFolder('child', root.id); const grand = await mkFolder('grand', child.id);
    const patch = (id: string, body: object) => call(canvas, admin, 'PATCH', `/canvas-folders/${id}`, body);
    expect((await patch(root.id, { parentId: root.id })).status).toBe(400);
    expect((await patch(root.id, { parentId: grand.id })).status).toBe(400);
    expect((await patch(root.id, { parentId: child.id })).status).toBe(400);
    expect((await patch(child.id, { parentId: grand.id })).status).toBe(400);
    expect((await patch(child.id, { parentId: newId() })).status).toBe(404);
    // a rename leaves the parent alone (regression: the create schema's default used to reset it to null)
    const renamed = await patch(grand.id, { name: 'grand2' });
    expect(renamed.body.parentId).toBe(child.id); expect(renamed.body.name).toBe('grand2');
    // moving to a sibling branch and to the root works
    const other = await mkFolder('other');
    expect((await patch(grand.id, { parentId: other.id })).body.parentId).toBe(other.id);
    expect((await patch(grand.id, { parentId: null })).body.parentId).toBeNull();
    expect((await patch(root.id, { parentId: other.id })).status).toBe(200);
    const events = await eventsOf(grand.id);
    expect(events.map((e) => e.type)).toEqual(['created', 'updated', 'moved', 'moved']);
    expect(events[3].changes).toEqual([{ field: 'parentId', from: other.id, to: null }]);
  });

  it('does not let a folder with an archived canvas be deleted, and validates the folder on unarchive', async () => {
    const f = await mkFolder('Keep'); const c = await mkCanvas('Filed', { folderId: f.id });
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { isArchived: true });
    expect((await call(canvas, admin, 'DELETE', `/canvas-folders/${f.id}`)).status).toBe(409);
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { isArchived: false, folderId: null });
    expect((await call(canvas, admin, 'DELETE', `/canvas-folders/${f.id}`)).status).toBe(200);
    expect((await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { folderId: f.id })).status).toBe(404);
  });
});

describe('canvas CrmEvents', () => {
  it('records canvas lifecycle and graph changes without node content', async () => {
    const f = await mkFolder('Events'); const c = await mkCanvas('Evented', { folderId: f.id }); const [n1, n2] = [newId(), newId()];
    await changes(c.id, { upsertNodes: [text(n1, { markdown: 'SECRET-BODY' }), text(n2)], upsertEdges: [{ id: newId(), fromNodeId: n1, toNodeId: n2 }] });
    await changes(c.id, { viewport: { x: 5, y: 5, zoom: 1 } }); // viewport only: no event
    await changes(c.id, { deleteNodeIds: [n1] });
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { title: 'Renamed', tags: ['x'] });
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { isArchived: true });
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { viewport: { x: 9, y: 9, zoom: 1 } }); // no event
    await call(canvas, admin, 'DELETE', `/canvases/${c.id}`);
    const ev = await eventsOf(c.id);
    expect(ev.map((e) => e.type)).toEqual(['created', 'updated', 'updated', 'updated', 'archived', 'deleted']);
    expect(ev.every((e) => e.entityType === 'canvas' && e.actorId === admin.user.id)).toBe(true);
    expect(ev[1].meta).toEqual({ nodesUpserted: 2, nodesDeleted: 0, edgesUpserted: 1, edgesDeleted: 0 });
    expect(ev[2].meta).toEqual({ nodesUpserted: 0, nodesDeleted: 1, edgesUpserted: 0, edgesDeleted: 1 });
    expect(ev[3].changes.map((x: any) => x.field)).toEqual(['title', 'tags']);
    expect(JSON.stringify(ev)).not.toContain('SECRET-BODY');
    expect((await eventsOf(f.id)).map((e) => e.type)).toEqual(['created']);
  });

  it('writes no event for a rejected change', async () => {
    const c = await mkCanvas('Quiet');
    await changes(c.id, { upsertNodes: [{ id: newId(), type: 'file', x: 0, y: 0, fileId: newId() }] });
    expect((await eventsOf(c.id)).map((e) => e.type)).toEqual(['created']);
  });
});

describe('canvas list filters', () => {
  it('combines folder, archived, search and tag filters; archived and active never mix', async () => {
    const fa = await mkFolder('FA'); const fb = await mkFolder('FB');
    const mk = async (title: string, folderId: string | null, tags: string[] = [], archived = false) => {
      const c = await mkCanvas(title, { folderId, tags });
      if (archived) await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { isArchived: true });
      return c;
    };
    await mk('Zeta plan', fa.id, ['sales']); await mk('Zeta notes', fa.id, ['ops']); await mk('Zeta old', fa.id, ['sales'], true);
    await mk('Zeta other', fb.id); await mk('Zeta root', null); await mk('Zeta root archived', null, [], true); await mk('Omega', fa.id);

    expect(await titles({ folderId: fa.id })).toEqual(['Omega', 'Zeta notes', 'Zeta plan']);
    expect(await titles({ folderId: fa.id, archived: 'false' })).toEqual(['Omega', 'Zeta notes', 'Zeta plan']);
    expect(await titles({ archived: 'true' })).toEqual(expect.arrayContaining(['Zeta old', 'Zeta root archived']));
    expect(await titles({ archived: 'true' })).not.toContain('Zeta plan');
    expect(await titles({ archived: 'true', folderId: fa.id })).toEqual(['Zeta old']);
    expect(await titles({ folderId: fa.id, tag: 'sales' })).toEqual(['Zeta plan']);
    // search: active only by default, across folders, case-insensitive prefix
    expect(await titles({ q: 'ZETA' })).toEqual(['Zeta notes', 'Zeta other', 'Zeta plan', 'Zeta root']);
    expect(await titles({ q: 'zeta', archived: 'true' })).toEqual(['Zeta old', 'Zeta root archived']);
    expect(await titles({ q: 'zeta', folderId: fa.id })).toEqual(['Zeta notes', 'Zeta plan']);
    expect(await titles({ q: 'zeta', folderId: fa.id, archived: 'true' })).toEqual(['Zeta old']);
    expect(await titles({ q: 'zeta', folderId: fa.id, tag: 'sales' })).toEqual(['Zeta plan']);
    expect(await titles({ q: 'zeta', folderId: fb.id, tag: 'sales' })).toEqual([]);
    expect(await titles({ q: 'zeta pl' })).toEqual(['Zeta plan']);
    // unsupported flag values are rejected
    expect((await call(canvas, admin, 'GET', '/canvases', undefined, { archived: 'maybe' })).status).toBe(400);
  });

  it('paginates search and folder listings with the same response shape', async () => {
    const f = await mkFolder('Pages');
    for (const t of ['Pager 1', 'Pager 2', 'Pager 3']) await mkCanvas(t, { folderId: f.id });
    await call(canvas, admin, 'PATCH', `/canvases/${(await call(canvas, admin, 'GET', '/canvases', undefined, { folderId: f.id })).body.items[1].id}`, { isArchived: true });
    for (const query of [{ folderId: f.id }, { q: 'pager', folderId: f.id }] as Record<string, string>[]) {
      const p1 = (await call(canvas, admin, 'GET', '/canvases', undefined, { ...query, limit: '1' })).body;
      expect(p1.items).toHaveLength(1); expect(p1.nextCursor).toBeTruthy();
      const p2 = (await call(canvas, admin, 'GET', '/canvases', undefined, { ...query, limit: '1', cursor: p1.nextCursor })).body;
      expect(p2.items).toHaveLength(1); expect(p2.items[0].id).not.toBe(p1.items[0].id);
      const p3 = (await call(canvas, admin, 'GET', '/canvases', undefined, { ...query, limit: '1', cursor: p2.nextCursor })).body;
      expect(p3.items).toHaveLength(0); expect(p3.nextCursor).toBeUndefined();
    }
  });
});

describe('batch limits and atomicity', () => {
  const nodes = (n: number) => Array.from({ length: n }, () => text());

  it('saves up to the transaction budget atomically and rejects anything larger before writing', async () => {
    const c = await mkCanvas('Big');
    const ok = await changes(c.id, { upsertNodes: nodes(97) }); // guard + 97 nodes + event = 99 <= 100
    expect(ok.status).toBe(200); expect(ok.body.atomic).toBeUndefined();
    const tooMany = await changes(c.id, { upsertNodes: nodes(100) });
    expect(tooMany.status).toBe(400);
    expect((await open(c.id)).nodes).toHaveLength(97); // nothing from the rejected request was written
    expect((await changes(c.id, { upsertNodes: nodes(50), upsertEdges: Array.from({ length: 60 }, () => ({ id: newId(), fromNodeId: (ok.body.nodes[0] as any).id, toNodeId: (ok.body.nodes[1] as any).id })) })).status).toBe(400);
    expect((await open(c.id)).nodes).toHaveLength(97);
  });

  it('rejects a node delete whose cascade does not fit in one transaction, without writing anything', async () => {
    const c = await mkCanvas('Hub'); const hub = newId();
    const leaves = Array.from({ length: 120 }, () => newId());
    await changes(c.id, { upsertNodes: [text(hub)] });
    for (let i = 0; i < leaves.length; i += 90) await changes(c.id, { upsertNodes: leaves.slice(i, i + 90).map((id) => text(id)) });
    for (let i = 0; i < leaves.length; i += 90) await changes(c.id, { upsertEdges: leaves.slice(i, i + 90).map((id) => ({ id: newId(), fromNodeId: hub, toNodeId: id })) });
    const before = await open(c.id); const eventsBefore = (await eventsOf(c.id)).length;
    expect(before.edges).toHaveLength(120);

    const res = await changes(c.id, { deleteNodeIds: [hub], upsertNodes: [text()], viewport: { x: 7, y: 7, zoom: 3 } });
    expect(res.status).toBe(400); expect(res.body.message).toMatch(/120 attached edges/);
    const after = await open(c.id);
    expect(after.nodes).toEqual(before.nodes); expect(after.edges).toEqual(before.edges); expect(after.canvas).toEqual(before.canvas);
    expect((await eventsOf(c.id)).length).toBe(eventsBefore);

    // the documented way out: delete edges in smaller requests, then the node
    const edgeIds = before.edges.map((e: any) => e.id);
    for (let i = 0; i < 120; i += 60) expect((await changes(c.id, { deleteEdgeIds: edgeIds.slice(i, i + 60) })).status).toBe(200);
    const last = await changes(c.id, { deleteNodeIds: [hub] });
    expect(last.status).toBe(200); expect(last.body.deletedEdgeIds).toEqual([]);
    expect((await open(c.id)).nodes).toHaveLength(120);
  });

  it('saves a cascade that exactly fills the transaction', async () => {
    const c = await mkCanvas('Edge of limit'); const hub = newId(); const leaves = Array.from({ length: 96 }, () => newId());
    await changes(c.id, { upsertNodes: [text(hub), ...leaves.map((id) => text(id))].slice(0, 90) });
    await changes(c.id, { upsertNodes: leaves.slice(89).map((id) => text(id)) });
    await changes(c.id, { upsertEdges: leaves.slice(0, 90).map((id) => ({ id: newId(), fromNodeId: hub, toNodeId: id })) });
    await changes(c.id, { upsertEdges: leaves.slice(90).map((id) => ({ id: newId(), fromNodeId: hub, toNodeId: id })) });
    // guard + 96 edges + hub + event = 99
    const res = await changes(c.id, { deleteNodeIds: [hub] });
    expect(res.status).toBe(200); expect(res.body.deletedEdgeIds).toHaveLength(96);
    expect((await open(c.id)).edges).toHaveLength(0);
  });

  it('is all-or-nothing within one request: a losing concurrent save leaves none of its writes behind', async () => {
    const c = await mkCanvas('Atomic'); const a = newId(); const [b1, b2] = [newId(), newId()];
    await changes(c.id, { upsertNodes: [text(a)] });
    // both saves pass the version pre-check or one hits the in-transaction condition; either way exactly one wins whole
    const [r1, r2] = await Promise.all([
      changes(c.id, { upsertNodes: [{ id: a, version: 0, x: 1 }, text(b1)] }),
      changes(c.id, { upsertNodes: [{ id: a, version: 0, x: 2 }, text(b2)] }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const winner = r1.status === 200 ? b1 : b2;
    const ids = (await open(c.id)).nodes.map((n: any) => n.id).sort();
    expect(ids).toEqual([a, winner].sort());
    expect((await eventsOf(c.id)).map((e) => e.type)).toEqual(['created', 'updated', 'updated']);
  });
});

describe('unknown and cross-canvas delete ids (client autosave behaviour)', () => {
  it('treats ids that were never saved as a no-op, like the client sends after create-then-delete within one debounce', async () => {
    const c = await mkCanvas('Autosave'); const keep = newId();
    await changes(c.id, { upsertNodes: [text(keep)] });
    const evBefore = (await eventsOf(c.id)).length;
    // the node and the edge were created and removed before the first save: only deletes arrive
    const res = await changes(c.id, { deleteNodeIds: [newId()], deleteEdgeIds: [newId()] });
    expect(res.status).toBe(200); expect(res.body).toEqual({ nodes: [], edges: [], deletedNodeIds: [], deletedEdgeIds: [] });
    expect((await eventsOf(c.id)).length).toBe(evBefore); // nothing changed, no event
    // mixed with real work: the real part is applied and only existing ids are reported
    const ghost = newId(); const n2 = newId();
    const mixed = await changes(c.id, { upsertNodes: [text(n2)], deleteNodeIds: [ghost, keep] });
    expect(mixed.status).toBe(200); expect(mixed.body.deletedNodeIds).toEqual([keep]);
    expect((await open(c.id)).nodes.map((n: any) => n.id)).toEqual([n2]);
    // retrying the same request (client re-queues on a network error) is safe
    expect((await changes(c.id, { deleteNodeIds: [keep] })).body.deletedNodeIds).toEqual([]);
  });

  it('never deletes, reports or reveals another canvas\'s ids', async () => {
    const a = await mkCanvas('A'); const b = await mkCanvas('B'); const [n1, n2, e1] = [newId(), newId(), newId()];
    await changes(a.id, { upsertNodes: [text(n1), text(n2)], upsertEdges: [{ id: e1, fromNodeId: n1, toNodeId: n2 }] });
    const res = await changes(b.id, { deleteNodeIds: [n1, n2], deleteEdgeIds: [e1] });
    expect(res.status).toBe(200); expect(res.body.deletedNodeIds).toEqual([]); expect(res.body.deletedEdgeIds).toEqual([]);
    const aOpen = await open(a.id);
    expect(aOpen.nodes).toHaveLength(2); expect(aOpen.edges).toHaveLength(1);
    // an update (version) of another canvas's node is a 404, and the response is identical for a guessed id
    const cross = await changes(b.id, { upsertNodes: [{ id: n1, version: 0, x: 5 }] });
    const guess = await changes(b.id, { upsertNodes: [{ id: newId(), version: 0, x: 5 }] });
    expect(cross.status).toBe(404); expect(guess.status).toBe(404); expect(cross.body.message).toBe(guess.body.message);
  });
});

describe('deleted-canvas cleanup job', () => {
  const rowsOf = async (canvasId: string) => (await scanAll(tables.canvases)).filter((r) => r.sk?.startsWith(`CANVAS#${canvasId}#NODE#`) || r.sk?.startsWith(`CANVAS#${canvasId}#EDGE#`));
  const markerOf = async (canvasId: string) => (await scanAll(tables.canvases)).find((r) => r.sk === `CANVASCLEANUP#${canvasId}`);
  const drain = () => cleanupDeletedCanvases({ maxCanvases: 1000 });
  const seed = async (title: string, nodes = 5) => {
    const c = await mkCanvas(title); const ids = Array.from({ length: nodes }, () => newId());
    await changes(c.id, { upsertNodes: ids.map((id) => text(id)), upsertEdges: ids.slice(1).map((id, i) => ({ id: newId(), fromNodeId: ids[i], toNodeId: id })) });
    return c;
  };
  beforeAll(async () => { await drain(); });

  it('queues a marker with the delete, purges nodes and edges later, keeps the tombstone and leaves active canvases alone', async () => {
    const dead = await seed('Dead', 5); const live = await seed('Live', 5);
    await call(canvas, admin, 'DELETE', `/canvases/${dead.id}`);
    expect(await markerOf(dead.id)).toBeTruthy(); expect(await markerOf(live.id)).toBeUndefined();
    expect(await rowsOf(dead.id)).toHaveLength(9); // pending: rows still there ...
    expect((await call(canvas, admin, 'GET', `/canvases/${dead.id}`)).status).toBe(404); // ... but inaccessible
    expect((await changes(dead.id, { upsertNodes: [text()] })).status).toBe(404);

    const run = await drain();
    expect(run).toMatchObject({ canvases: 1, completed: 1, deletedRows: 9 });
    expect(await rowsOf(dead.id)).toHaveLength(0); expect(await markerOf(dead.id)).toBeUndefined();
    expect(await inTenant(() => canvasRepo.get(dead.id, { includeDeleted: true }))).toMatchObject({ id: dead.id, deletedAt: expect.any(String) });
    expect((await call(canvas, admin, 'GET', `/canvases/${dead.id}`)).status).toBe(404);
    const liveOpen = await open(live.id);
    expect(liveOpen.nodes).toHaveLength(5); expect(liveOpen.edges).toHaveLength(4);
    expect(await drain()).toEqual({ canvases: 0, completed: 0, deletedRows: 0 }); // rerun is a no-op
  });

  it('resumes across bounded invocations and can be rerun or interrupted safely', async () => {
    const dead = await seed('Big dead', 7); const other = await seed('Other dead', 2);
    await call(canvas, admin, 'DELETE', `/canvases/${dead.id}`); await call(canvas, admin, 'DELETE', `/canvases/${other.id}`);
    const total = (await rowsOf(dead.id)).length; expect(total).toBe(13);
    // one transaction of two rows per run, one canvas per run
    const r1 = await cleanupDeletedCanvases({ maxCanvases: 1, maxBatches: 1, batchSize: 2 });
    expect(r1).toMatchObject({ canvases: 1, completed: 0, deletedRows: 2 });
    const left = (await rowsOf(dead.id)).length + (await rowsOf(other.id)).length;
    expect(left).toBe(total + 3 - 2);
    // an unfinished canvas goes to the back of the queue, so the next run serves the other canvas
    const r2 = await cleanupDeletedCanvases({ maxCanvases: 1, maxBatches: 1, batchSize: 2 });
    expect(r2.deletedRows).toBe(2);
    for (let i = 0; i < 20 && ((await markerOf(dead.id)) || (await markerOf(other.id))); i++) await cleanupDeletedCanvases({ maxCanvases: 1, maxBatches: 1, batchSize: 2 });
    expect(await rowsOf(dead.id)).toHaveLength(0); expect(await rowsOf(other.id)).toHaveLength(0);
    expect(await markerOf(dead.id)).toBeUndefined(); expect(await markerOf(other.id)).toBeUndefined();
    expect(await cleanupDeletedCanvases({ maxCanvases: 100 })).toEqual({ canvases: 0, completed: 0, deletedRows: 0 });
  });

  it('survives a crash after some rows were deleted (concurrent / duplicated runs)', async () => {
    const dead = await seed('Crashy', 6); await call(canvas, admin, 'DELETE', `/canvases/${dead.id}`);
    const results = await Promise.all([drain(), drain()]); // two overlapping invocations
    expect(results.reduce((n, r) => n + r.deletedRows, 0)).toBeGreaterThanOrEqual(11); // 6 nodes + 5 edges; overlapping runs may both count a row
    for (let i = 0; i < 3 && (await markerOf(dead.id)); i++) await drain();
    expect(await rowsOf(dead.id)).toHaveLength(0); expect(await markerOf(dead.id)).toBeUndefined();
  });

  it('never deletes data of an active canvas, even for a stray or stale marker', async () => {
    const live = await seed('Stray', 4);
    await inTenant(() => transact([cleanupMarkerItem(live.id)]));
    expect(await markerOf(live.id)).toBeTruthy();
    const run = await drain();
    expect(run.deletedRows).toBe(0);
    expect(await rowsOf(live.id)).toHaveLength(7); expect(await markerOf(live.id)).toBeUndefined();
    expect((await open(live.id)).nodes).toHaveLength(4);
    // a marker for a canvas that does not exist at all is dropped too
    const ghost = newId(); await inTenant(() => transact([cleanupMarkerItem(ghost)]));
    await drain(); expect(await markerOf(ghost)).toBeUndefined();
  });

  it('cleans each tenant\'s deleted canvas inside that tenant and leaves other tenants\' active canvases alone', async () => {
    const live = await seed('Tenant A live', 2);
    const bId = newId(); const bNode = newId(); const now = nowIso(); const by = newId();
    await runWithTenant('tenant-b', async () => {
      const c = await canvasRepo.create({ id: bId, folderId: null, title: 'B dead', tags: [], isArchived: false, viewport: { x: 0, y: 0, zoom: 1 }, createdAt: now, updatedAt: now, createdBy: by, deletedAt: null });
      await transact([{ Put: { TableName: tables.canvases, Item: { PK: `CANVAS#${bId}`, SK: `NODE#${bNode}`, id: bNode, canvasId: bId, type: 'text', x: 0, y: 0, width: 1, height: 1, zIndex: 0, color: null, version: 0, markdown: 'b' } } }]);
      await transact([canvasRepo.buildSoftDelete(c), cleanupMarkerItem(bId)]);
    });
    expect(await rowsOf(bId)).toHaveLength(1);
    expect(await drain()).toMatchObject({ completed: 1, deletedRows: 1 });
    expect(await rowsOf(bId)).toHaveLength(0); expect(await markerOf(bId)).toBeUndefined();
    expect(await rowsOf(live.id)).toHaveLength(3);
  });
});

describe('concurrent folder moves', () => {
  const patch = (id: string, parentId: string | null) => call(canvas, admin, 'PATCH', `/canvas-folders/${id}`, { parentId });
  const parents = async () => new Map((await inTenant(() => canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' }))).map((f) => [f.id, f.parentId]));
  const hasCycle = (m: Map<string, string | null>) => [...m.keys()].some((start) => { const seen = new Set<string>(); for (let c: string | null | undefined = start; c; c = m.get(c)) { if (seen.has(c)) return true; seen.add(c); } return false; });

  it('refuses a move validated against a stale folder tree (A under B while B went under A)', async () => {
    const a = await mkFolder('A'); const b = await mkFolder('B');
    const stale = await inTenant(() => canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' }));
    expect((await patch(b.id, a.id)).status).toBe(200); // B under A
    const spy = vi.spyOn(canvasFolderRepo, 'all').mockResolvedValueOnce(stale); // the competing request read the tree before that
    const res = await patch(a.id, b.id); // A under B: would close the loop
    spy.mockRestore();
    expect(res.status).toBe(409);
    const m = await parents(); expect(m.get(a.id)).toBeNull(); expect(m.get(b.id)).toBe(a.id); expect(hasCycle(m)).toBe(false);
  });

  it('also guards deeper ancestors and a changed parent of the moved folder itself', async () => {
    const a = await mkFolder('A'); const b = await mkFolder('B', a.id); const c = await mkFolder('C'); const d = await mkFolder('D');
    const stale = await inTenant(() => canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' }));
    expect((await patch(a.id, c.id)).status).toBe(200); // A under C, after the stale read
    const spy = vi.spyOn(canvasFolderRepo, 'all').mockResolvedValueOnce(stale);
    expect((await patch(c.id, b.id)).status).toBe(409); // C under B (B under A under C) would cycle; B's ancestor A moved
    spy.mockRestore();
    const spy2 = vi.spyOn(canvasFolderRepo, 'all').mockResolvedValueOnce(stale);
    expect((await patch(d.id, null)).status).toBe(200); // root move needs no ancestor guard
    spy2.mockRestore();
    expect(hasCycle(await parents())).toBe(false);
  });

  it('keeps the tree acyclic when moves really run in parallel, and still allows legal moves', async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b, c] = [await mkFolder('a'), await mkFolder('b'), await mkFolder('c')];
      const rs = await Promise.all([patch(a.id, b.id), patch(b.id, c.id), patch(c.id, a.id)]);
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
      for (const r of rs) expect([200, 400, 409]).toContain(r.status);
      expect(hasCycle(await parents())).toBe(false);
    }
    const x = await mkFolder('x'); const y = await mkFolder('y');
    expect((await patch(y.id, x.id)).status).toBe(200); expect((await patch(y.id, null)).status).toBe(200);
    expect((await patch(y.id, newId())).status).toBe(404);
  });
});

describe('referential-integrity races', () => {
  const orphans = async () => {
    const rows = await scanAll(tables.canvases);
    const deleted = new Set(rows.filter((r) => r._entityType === 'CanvasFolder' && r.deletedAt).map((r) => r.id));
    return rows.filter((r) => r._entityType === 'Canvas' && !r.deletedAt && r.folderId && deleted.has(r.folderId)).map((r) => r.title);
  };
  const folderRow = async (id: string) => (await scanAll(tables.canvases)).find((r) => r._entityType === 'CanvasFolder' && r.id === id)!;
  /** Runs `inject` inside the request, right after the real call to repo[method] returned (i.e. between validation and commit). */
  const afterOnce = <T extends object>(repo: T, method: keyof T & string, inject: () => Promise<void>) => {
    const orig = (repo[method] as any).bind(repo);
    return vi.spyOn(repo as any, method).mockImplementationOnce((async (...args: unknown[]) => { const r = await orig(...args); await inject(); return r; }) as any);
  };
  const delFolder = (id: string) => call(canvas, admin, 'DELETE', `/canvas-folders/${id}`);

  it('folder deletion committing between create\'s validation and commit fails the create', async () => {
    const f = await mkFolder('Race create');
    const spy = afterOnce(canvasFolderRepo, 'require', async () => { expect((await delFolder(f.id)).status).toBe(200); });
    const res = await post('/canvases', { title: 'Late', folderId: f.id });
    spy.mockRestore();
    expect(res.status).toBe(404);
    expect(await titles({ folderId: f.id })).toEqual([]);
    expect(await orphans()).toEqual([]);
  });

  it('a canvas created between the delete\'s emptiness read and its commit blocks the delete (409)', async () => {
    const f = await mkFolder('Race delete');
    let calls = 0; const orig = canvasRepo.query.bind(canvasRepo);
    const spy = vi.spyOn(canvasRepo, 'query').mockImplementation((async (o: any) => {
      const r = await orig(o);
      if (++calls === 2) expect((await post('/canvases', { title: 'Sneaky', folderId: f.id })).status).toBe(201); // after both pre-reads saw an empty folder
      return r;
    }) as any);
    const res = await delFolder(f.id);
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect(await titles({ folderId: f.id })).toEqual(['Sneaky']);
    expect((await folderRow(f.id)).deletedAt).toBeFalsy();
    expect(await orphans()).toEqual([]);
  });

  it('moving an existing canvas into a folder races with deleting it, both orders', async () => {
    const f = await mkFolder('Race move'); const c = await mkCanvas('Mover');
    const spy = afterOnce(canvasFolderRepo, 'require', async () => { expect((await delFolder(f.id)).status).toBe(200); });
    const res = await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { folderId: f.id });
    spy.mockRestore();
    expect(res.status).toBe(404);
    expect((await call(canvas, admin, 'GET', `/canvases/${c.id}`)).body.canvas.folderId).toBeNull();

    const g = await mkFolder('Race move 2'); const d = await mkCanvas('Mover 2');
    let calls = 0; const orig = canvasRepo.query.bind(canvasRepo);
    const spy2 = vi.spyOn(canvasRepo, 'query').mockImplementation((async (o: any) => {
      const r = await orig(o);
      if (++calls === 2) expect((await call(canvas, admin, 'PATCH', `/canvases/${d.id}`, { folderId: g.id })).status).toBe(200);
      return r;
    }) as any);
    const res2 = await delFolder(g.id);
    spy2.mockRestore();
    expect(res2.status).toBe(409);
    expect((await call(canvas, admin, 'GET', `/canvases/${d.id}`)).body.canvas.folderId).toBe(g.id);
    expect(await orphans()).toEqual([]);
  });

  it('keeps the membership counter in step with create, move, archive and delete, and still blocks deleting a non-empty folder', async () => {
    const f = await mkFolder('Counter'); const g = await mkFolder('Counter 2');
    const c = await mkCanvas('Counted', { folderId: f.id }); const count = async (id: string) => (await folderRow(id)).canvasCount ?? 0;
    expect(await count(f.id)).toBe(1);
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { isArchived: true }); expect(await count(f.id)).toBe(1); // archived still counts
    expect((await delFolder(f.id)).status).toBe(409);
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { folderId: g.id }); expect([await count(f.id), await count(g.id)]).toEqual([0, 1]);
    await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { title: 'renamed', folderId: g.id }); expect(await count(g.id)).toBe(1); // no change, no count
    expect((await delFolder(f.id)).status).toBe(200);
    await call(canvas, admin, 'DELETE', `/canvases/${c.id}`); expect(await count(g.id)).toBe(0);
    expect((await delFolder(g.id)).status).toBe(200);
    // two simultaneous moves of the same canvas: one wins whole, counters stay right
    const h1 = await mkFolder('H1'); const h2 = await mkFolder('H2'); const m = await mkCanvas('Twice');
    const rs = await Promise.all([call(canvas, admin, 'PATCH', `/canvases/${m.id}`, { folderId: h1.id }), call(canvas, admin, 'PATCH', `/canvases/${m.id}`, { folderId: h2.id })]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await count(h1.id)) + (await count(h2.id))).toBe(1);
  });

  const racyRef = async (type: 'file' | 'folder' | 'canvas') => {
    const c = await mkCanvas(`Ref ${type}`); const nid = newId();
    const target = type === 'file' ? await mkFile() : type === 'folder' ? await mkFolder('Target') : await mkCanvas('Target canvas');
    const del = async () => {
      if (type === 'file') await transact([fileRepo.buildSoftDelete(target)]);
      else if (type === 'folder') expect((await delFolder(target.id)).status).toBe(200);
      else expect((await call(canvas, admin, 'DELETE', `/canvases/${target.id}`)).status).toBe(200);
    };
    const node = { id: nid, type, x: 0, y: 0, ...(type === 'file' ? { fileId: target.id } : type === 'folder' ? { targetFolderId: target.id } : { targetCanvasId: target.id }) };
    const repo: any = type === 'file' ? fileRepo : type === 'folder' ? canvasFolderRepo : canvasRepo;
    // `canvasRepo.require` is also used to load the canvas itself, so skip the first call for the canvas type
    let n = 0; let fired = false; const orig = repo.require.bind(repo);
    const spy = vi.spyOn(repo, 'require').mockImplementation((async (...a: unknown[]) => { const r = await orig(...a); if (!fired && (type !== 'canvas' || ++n === 2)) { fired = true; await del(); } return r; }) as any);
    const evBefore = (await eventsOf(c.id)).length;
    const res = await changes(c.id, { upsertNodes: [node, text()] });
    spy.mockRestore();
    expect(res.status).toBe(404); expect(res.body.message).toBe(`${type} not found`);
    expect((await open(c.id)).nodes).toHaveLength(0); // the other node in the same request was not written either
    expect((await eventsOf(c.id)).length).toBe(evBefore);
  };
  it('fails the whole save when a file target is deleted between validation and commit', () => racyRef('file'));
  it('fails the whole save when a folder target is deleted between validation and commit', () => racyRef('folder'));
  it('fails the whole save when a canvas target is deleted between validation and commit', () => racyRef('canvas'));

  it('does not revalidate unchanged references, and a deleted target blocks only new/changed ones', async () => {
    const c = await mkCanvas('Keep'); const t = await mkFolder('T'); const nid = newId();
    await changes(c.id, { upsertNodes: [{ id: nid, type: 'folder', x: 0, y: 0, targetFolderId: t.id }] });
    await delFolder(t.id);
    expect((await changes(c.id, { upsertNodes: [{ id: nid, version: 0, x: 40 }] })).status).toBe(200);
    expect((await changes(c.id, { upsertNodes: [{ id: newId(), type: 'folder', x: 0, y: 0, targetFolderId: t.id }] })).status).toBe(404);
  });

  it('counts reference checks in the 100-item budget and writes nothing when over it', async () => {
    const c = await mkCanvas('Budget'); const folders: any[] = [];
    for (let i = 0; i < 50; i++) folders.push(await mkFolder(`B${i}`));
    const refNode = (f: any) => ({ id: newId(), type: 'folder', x: 0, y: 0, targetFolderId: f.id });
    const evBefore = (await eventsOf(c.id)).length;
    // guard + 50 checks + 50 nodes + event = 102
    const over = await changes(c.id, { upsertNodes: folders.map(refNode) });
    expect(over.status).toBe(400); expect(over.body.message).toMatch(/102 writes/);
    expect((await open(c.id)).nodes).toHaveLength(0); expect((await eventsOf(c.id)).length).toBe(evBefore);
    // 49: guard + 49 + 49 + event = exactly 100
    expect((await changes(c.id, { upsertNodes: folders.slice(0, 49).map(refNode) })).status).toBe(200);
    expect((await open(c.id)).nodes).toHaveLength(49);
    // the same target many times needs one check only
    const c2 = await mkCanvas('Budget 2');
    expect((await changes(c2.id, { upsertNodes: Array.from({ length: 90 }, () => refNode(folders[0])) })).status).toBe(200);
  });
});

describe('folder membership counters: legacy folders and child folders', () => {
  const row = async (id: string) => (await scanAll(tables.canvases)).find((r) => r._entityType === 'CanvasFolder' && r.id === id)!;
  const raw = (id: string, expr: string, values?: Record<string, unknown>) => inTenant(() => doc.send(new UpdateCommand({ TableName: tables.canvases, Key: { PK: `CANVASFOLDER#${id}`, SK: 'META' }, UpdateExpression: expr, ...(values ? { ExpressionAttributeValues: values } : {}) })));
  /** Turns a folder into a pre-counter ("legacy") one. */
  const legacify = (id: string) => raw(id, 'REMOVE canvasCount, childCount, countsV');
  const delFolder = (id: string) => call(canvas, admin, 'DELETE', `/canvas-folders/${id}`);
  const patchFolder = (id: string, parentId: string | null) => call(canvas, admin, 'PATCH', `/canvas-folders/${id}`, { parentId });
  const counts = async (id: string) => { const r = await row(id); return [r.canvasCount, r.childCount, r.countsV]; };
  const afterOnce = <T extends object>(repo: T, method: keyof T & string, inject: () => Promise<void>) => {
    const orig = (repo[method] as any).bind(repo);
    return vi.spyOn(repo as any, method).mockImplementationOnce((async (...args: unknown[]) => { const r = await orig(...args); await inject(); return r; }) as any);
  };
  const badTree = async () => {
    const rows = await scanAll(tables.canvases);
    const folders = rows.filter((r) => r._entityType === 'CanvasFolder'); const dead = new Set(folders.filter((f) => f.deletedAt).map((f) => f.id));
    const liveFolderUnderDead = folders.filter((f) => !f.deletedAt && f.parentId && dead.has(f.parentId)).map((f) => f.name);
    const canvasInDead = rows.filter((r) => r._entityType === 'Canvas' && !r.deletedAt && r.folderId && dead.has(r.folderId)).map((r) => r.title);
    const negative = folders.filter((f) => f.canvasCount < 0 || f.childCount < 0).map((f) => f.name);
    return { liveFolderUnderDead, canvasInDead, negative };
  };
  /** Deletes a folder while the pre-transaction reads (GSI) look empty, as with a lagging index. */
  const delFolderLagging = async (id: string) => {
    const s1 = vi.spyOn(canvasFolderRepo, 'all').mockResolvedValue([] as any); const s2 = vi.spyOn(canvasRepo, 'query').mockResolvedValue({ items: [] } as any);
    try { return await delFolder(id); } finally { s1.mockRestore(); s2.mockRestore(); }
  };
  const clean = { liveFolderUnderDead: [], canvasInDead: [], negative: [] };

  it('fails closed for a legacy folder: counts it from consistent reads (archived canvases and child folders included) before any delete', async () => {
    const f = await mkFolder('Legacy'); const c1 = await mkCanvas('L1', { folderId: f.id }); const c2 = await mkCanvas('L2', { folderId: f.id });
    await call(canvas, admin, 'PATCH', `/canvases/${c2.id}`, { isArchived: true });
    const kid = await mkFolder('Legacy kid', f.id);
    await legacify(f.id); expect(await counts(f.id)).toEqual([undefined, undefined, undefined]);
    // simulate a lagging GSI: the pre-reads see an empty folder, so only the transaction condition can stop the delete
    const s1 = vi.spyOn(canvasFolderRepo, 'all').mockResolvedValue([] as any); const s2 = vi.spyOn(canvasRepo, 'query').mockResolvedValue({ items: [] } as any);
    const res = await delFolder(f.id); s1.mockRestore(); s2.mockRestore();
    expect(res.status).toBe(409);
    expect(await counts(f.id)).toEqual([2, 1, 1]); // initialised exactly, archived canvas included
    await call(canvas, admin, 'DELETE', `/canvases/${c1.id}`); await call(canvas, admin, 'PATCH', `/canvases/${c2.id}`, { folderId: null }); await delFolder(kid.id);
    expect(await counts(f.id)).toEqual([0, 0, 1]);
    expect((await delFolder(f.id)).status).toBe(200);
    // an empty legacy folder is deletable (initialised to zero on the way)
    const e = await mkFolder('Legacy empty'); await legacify(e.id);
    expect((await delFolder(e.id)).status).toBe(200);
    expect(await badTree()).toEqual(clean);
  });

  it('never trusts a missing, partial or negative counter and never lets one go negative', async () => {
    const f = await mkFolder('Bad counters'); const c = await mkCanvas('Inside', { folderId: f.id });
    // partial legacy state: a counter without the initialised marker is re-derived, not believed
    await raw(f.id, 'SET canvasCount = :z REMOVE countsV, childCount', { ':z': 0 });
    expect((await delFolderLagging(f.id)).status).toBe(409); expect(await counts(f.id)).toEqual([1, 0, 1]);
    // corrupted-but-marked counters block deletion
    await raw(f.id, 'SET canvasCount = :n', { ':n': -1 }); expect((await delFolderLagging(f.id)).status).toBe(409);
    // a decrement that would go below zero is refused, and the counter stays put
    await raw(f.id, 'SET canvasCount = :n', { ':n': 0 });
    expect((await call(canvas, admin, 'PATCH', `/canvases/${c.id}`, { folderId: null })).status).toBe(409);
    expect((await call(canvas, admin, 'DELETE', `/canvases/${c.id}`)).status).toBe(409);
    expect((await counts(f.id))[0]).toBe(0);
    expect((await call(canvas, admin, 'GET', `/canvases/${c.id}`)).body.canvas.folderId).toBe(f.id);
    // missing folder rows are ignored by the initialiser
    await inTenant(() => ensureFolderCounts([newId(), null, undefined]));
  });

  it('a backfill never overwrites a newer exact counter and stays exact when membership changes race with it', async () => {
    const f = await mkFolder('Backfill'); const a = await mkCanvas('A', { folderId: f.id }); const b = await mkCanvas('B', { folderId: f.id });
    await call(canvas, admin, 'PATCH', `/canvases/${b.id}`, { isArchived: true });
    // newer count wins: backfill after the folder is initialised and changed does nothing
    await call(canvas, admin, 'PATCH', `/canvases/${a.id}`, { folderId: null }); expect(await counts(f.id)).toEqual([1, 0, 1]);
    await inTenant(() => backfillFolderCounts());
    expect(await counts(f.id)).toEqual([1, 0, 1]);

    // racing: legacy folder, backfill + create + move-out + delete at the same time, several rounds
    for (let round = 0; round < 4; round++) {
      const g = await mkFolder(`Race ${round}`); const m1 = await mkCanvas(`m1-${round}`, { folderId: g.id }); await mkCanvas(`m2-${round}`, { folderId: g.id });
      await legacify(g.id);
      await Promise.all([
        inTenant(() => backfillFolderCounts()),
        post('/canvases', { title: `new-${round}`, folderId: g.id }),
        call(canvas, admin, 'PATCH', `/canvases/${m1.id}`, { folderId: null }),
        mkFolder(`kid-${round}`, g.id),
      ]);
      const actualCanvases = (await scanAll(tables.canvases)).filter((r) => r._entityType === 'Canvas' && !r.deletedAt && r.folderId === g.id).length;
      const actualKids = (await scanAll(tables.canvases)).filter((r) => r._entityType === 'CanvasFolder' && !r.deletedAt && r.parentId === g.id).length;
      expect(await counts(g.id)).toEqual([actualCanvases, actualKids, 1]);
      expect((await delFolder(g.id)).status).toBe(409); // still has members
    }
    expect(await badTree()).toEqual(clean);
  });

  it('tracks child folders on create, move in/out, root move and delete, and blocks deleting a parent that has children', async () => {
    const p = await mkFolder('Parent'); const q = await mkFolder('Parent 2');
    const k = await mkFolder('Kid', p.id); expect(await counts(p.id)).toEqual([0, 1, 1]);
    expect((await delFolder(p.id)).status).toBe(409);
    expect((await patchFolder(k.id, q.id)).status).toBe(200); expect([(await counts(p.id))[1], (await counts(q.id))[1]]).toEqual([0, 1]);
    expect((await patchFolder(k.id, q.id)).status).toBe(200); expect((await counts(q.id))[1]).toBe(1); // same parent: unchanged
    expect((await call(canvas, admin, 'PATCH', `/canvas-folders/${k.id}`, { name: 'Kid renamed' })).body.parentId).toBe(q.id);
    expect((await patchFolder(k.id, null)).status).toBe(200); expect((await counts(q.id))[1]).toBe(0);
    expect((await patchFolder(k.id, p.id)).status).toBe(200);
    expect((await delFolder(k.id)).status).toBe(200); expect((await counts(p.id))[1]).toBe(0);
    expect((await delFolder(p.id)).status).toBe(200);
    // moving within one ancestor chain (old parent is also an ancestor of the new parent) keeps both counters right
    const a = await mkFolder('A'); const b = await mkFolder('B', a.id); const c = await mkFolder('C', b.id); const d = await mkFolder('D', a.id);
    expect((await patchFolder(d.id, c.id)).status).toBe(200);
    expect([(await counts(a.id))[1], (await counts(b.id))[1], (await counts(c.id))[1]]).toEqual([1, 1, 1]);
    expect((await patchFolder(a.id, d.id)).status).toBe(400); // cycle prevention intact
    expect((await patchFolder(a.id, a.id)).status).toBe(400); expect((await patchFolder(a.id, newId())).status).toBe(404);
    expect(await badTree()).toEqual(clean);
  });

  it('child-folder create racing with parent deletion has one winner, in both orders', async () => {
    const p = await mkFolder('P create-race');
    const spy = afterOnce(canvasFolderRepo, 'require', async () => { expect((await delFolder(p.id)).status).toBe(200); });
    const res = await post('/canvas-folders', { name: 'late kid', parentId: p.id }); spy.mockRestore();
    expect(res.status).toBe(404);

    const q = await mkFolder('Q delete-race');
    const spy2 = afterOnce(canvasFolderRepo, 'all', async () => { expect((await post('/canvas-folders', { name: 'sneaky kid', parentId: q.id })).status).toBe(201); });
    const res2 = await delFolder(q.id); spy2.mockRestore(); // the delete's emptiness read ran before the kid existed
    expect(res2.status).toBe(409); expect((await counts(q.id))[1]).toBe(1);
    expect(await badTree()).toEqual(clean);
  });

  it('child-folder move racing with parent deletion has one winner, in both orders', async () => {
    const kid = await mkFolder('mover'); const p = await mkFolder('P move-race');
    const spy = afterOnce(canvasFolderRepo, 'all', async () => { expect((await delFolder(p.id)).status).toBe(200); });
    const res = await patchFolder(kid.id, p.id); spy.mockRestore();
    expect(res.status).toBe(409); expect((await row(kid.id)).parentId).toBeNull();

    const q = await mkFolder('Q move-race'); const kid2 = await mkFolder('mover 2');
    const spy2 = afterOnce(canvasFolderRepo, 'all', async () => { expect((await patchFolder(kid2.id, q.id)).status).toBe(200); });
    const res2 = await delFolder(q.id); spy2.mockRestore();
    expect(res2.status).toBe(409); expect((await row(kid2.id)).parentId).toBe(q.id); expect((await counts(q.id))[1]).toBe(1);
    expect(await badTree()).toEqual(clean);
  });

  it('counts every counter update and guard in the folder-move budget and writes nothing when over it', async () => {
    const mover = await mkFolder('Deep mover'); let parent: any = null;
    for (let i = 0; i < 99; i++) parent = await mkFolder(`d${i}`, parent?.id ?? null);
    const before = [await counts(parent.id), await counts(mover.id)];
    const res = await patchFolder(mover.id, parent.id);
    expect(res.status).toBe(400); expect(res.body.message).toMatch(/too deeply/);
    expect((await row(mover.id)).parentId).toBeNull(); expect([await counts(parent.id), await counts(mover.id)]).toEqual(before);
    // a shallower target still works
    const shallow = await mkFolder('shallow'); expect((await patchFolder(mover.id, shallow.id)).status).toBe(200);
  }, 120_000);
});
