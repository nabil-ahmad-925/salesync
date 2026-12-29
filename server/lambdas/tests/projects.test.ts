import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { call, createTables, dropTables, makeUser, scanAll, type TestUser } from './helpers';
import { handler as projects } from '../src/handlers/projects';
import { handler as deals } from '../src/handlers/deals';
import { tables } from '../src/shared/db/client';
import { roleRepo } from '../src/shared/db/repos';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { newId, nowIso } from '../src/shared/db/util';
import { SYSTEM_ROLES } from '../src/shared/types/permissions';
import { assertTxSize, computeProgress } from '../src/shared/domain/projects';
import { beginProjectDelete, deleteProject, deleteTask, getTask, planAssigneeLinks, updateTask } from '../src/shared/domain/project-tasks';
import { projectRepo, projectTaskRepo, taskIndexPk } from '../src/shared/db/repos';
import { doc } from '../src/shared/db/client';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';

// Test-local seam over transact(): passes straight through unless a test installs a hook (used to fail the final delete transaction).
const txHook = vi.hoisted(() => ({ fn: null as null | ((items: any[], run: () => Promise<void>) => Promise<void>) }));
vi.mock('../src/shared/db/tx', async (orig) => {
  const m = await orig<typeof import('../src/shared/db/tx')>();
  return { ...m, transact: (items: any[], onCancel?: any) => (txHook.fn ? txHook.fn(items, () => m.transact(items, onCancel)) : m.transact(items, onCancel)) };
});
vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());

let admin: TestUser; let rep: TestUser; let viewer: TestUser; let outsider: TestUser;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep'); viewer = await makeUser('viewer');
  const roleId = newId(); const now = nowIso();
  await runWithTenant('tenant-b', () => roleRepo.create({ id: roleId, name: 'admin', permissions: SYSTEM_ROLES.admin, isSystem: true, createdAt: now, updatedAt: now, createdBy: roleId, deletedAt: null }));
  outsider = { user: { ...admin.user, id: newId(), tenantId: 'tenant-b' }, roleId };
});
afterAll(dropTables);

const column = async (name = `Col-${newId()}`) => (await call(projects, admin, 'POST', '/project-columns', { name })).body;
const project = async (columnId: string, extra: Record<string, unknown> = {}, as = admin) => {
  const res = await call(projects, as, 'POST', '/projects', { title: `P-${newId().slice(-6)}`, columnId, ...extra });
  expect(res.status).toBe(201);
  return res.body;
};
const task = async (projectId: string, extra: Record<string, unknown> = {}, as = admin) => {
  const res = await call(projects, as, 'POST', '/project-tasks', { projectId, subject: `T-${newId().slice(-6)}`, ...extra });
  expect(res.status).toBe(201);
  return res.body;
};
const getProject = async (id: string, as = admin) => (await call(projects, as, 'GET', `/projects/${id}`)).body;
const events = async (entityId: string) => (await scanAll(tables.events)).filter((e) => e.entityId === entityId).sort((a, b) => a.sk.localeCompare(b.sk));
async function drain(path: string, query: Record<string, string>, as = admin, limit = 2) {
  const pages: string[][] = []; let cursor: string | undefined;
  do {
    const res = await call(projects, as, 'GET', path, undefined, { ...query, limit: String(limit), ...(cursor ? { cursor } : {}) });
    expect(res.status).toBe(200);
    pages.push(res.body.items.map((i: any) => i.id)); cursor = res.body.nextCursor ?? undefined;
  } while (cursor && pages.length < 20);
  return pages;
}

describe('project create/get/update and validation', () => {
  it('creates a project with the list fields and reads it back', async () => {
    const col = await column('Planning');
    const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: `Pipe-${newId()}`, stages: [{ name: 'A' }, { name: 'B' }] })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Linked', pipelineId: pipeline.id, stageId: pipeline.stages[0].id })).body;
    const p = await project(col.id, { title: 'Site rebuild', tags: ['web', 'urgent'], startDate: '2026-01-05', endDate: '2026-03-01', linkedDealIds: [deal.id, deal.id] });
    expect(p).toMatchObject({ title: 'Site rebuild', tags: ['web', 'urgent'], startDate: '2026-01-05', endDate: '2026-03-01', linkedDealIds: [deal.id], columnId: col.id, isArchived: false, version: 0, taskCount: 0 });
    expect(p.phase).toMatchObject({ id: col.id, name: 'Planning' });
    expect(p.board).toMatchObject({ name: 'Projects' });
    expect(p.progress).toEqual({ source: 'tasks', done: 0, total: 0, percent: 0 });
    expect((await getProject(p.id)).title).toBe('Site rebuild');
  });
  it('rejects bad input', async () => {
    const col = await column();
    const post = (b: Record<string, unknown>) => call(projects, admin, 'POST', '/projects', { columnId: col.id, ...b });
    expect((await post({})).status).toBe(400);
    expect((await post({ title: '' })).status).toBe(400);
    expect((await post({ title: 'x', startDate: '2026-02-30' })).status).toBe(400);
    expect((await post({ title: 'x', startDate: '2026-05-02', endDate: '2026-05-01' })).status).toBe(400);
    expect((await post({ title: 'x', tags: ['ok', ''] })).status).toBe(400);
    expect((await post({ title: 'x', linkedDealIds: ['not-an-id'] })).status).toBe(400);
    expect((await post({ title: 'x', linkedDealIds: [newId()] })).status).toBe(404);
    expect((await call(projects, admin, 'POST', '/projects', { title: 'x', columnId: newId() })).status).toBe(404);
    expect((await call(projects, admin, 'GET', `/projects/${newId()}`)).status).toBe(404);
  });
  it('updates fields with version checks, keeps unsent fields, and validates the merged date range', async () => {
    const p = await project((await column()).id, { startDate: '2026-02-01', endDate: '2026-02-28', tags: ['a'] });
    const upd = await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'Renamed', version: p.version });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ title: 'Renamed', version: 1, startDate: '2026-02-01', endDate: '2026-02-28', tags: ['a'], progressSource: 'tasks' });
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { endDate: '2026-01-01' })).status).toBe(400);
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { startDate: null, endDate: null })).body).toMatchObject({ startDate: null, endDate: null });
  });
  it('rejects a stale version with 409 and never applies the stale write', async () => {
    const p = await project((await column()).id);
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'First', version: 0 })).status).toBe(200);
    const stale = await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'Stale', version: 0 });
    expect(stale.status).toBe(409);
    expect((await getProject(p.id)).title).toBe('First');
    const mv = await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: p.columnId, version: 0 });
    expect(mv.status).toBe(409);
  });
  it('lets only one of two concurrent updates win', async () => {
    const p = await project((await column()).id);
    const results = await Promise.all([1, 2, 3].map((n) => call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: `C${n}`, version: 0 })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect((await getProject(p.id)).version).toBe(1);
  });
  it('keeps credentials write-protected and never returns secrets', async () => {
    const p = await project((await column()).id);
    expect((await call(projects, rep, 'PATCH', `/projects/${p.id}`, { title: 'nope' })).status).toBe(403);
    const withCred = await call(projects, admin, 'PATCH', `/projects/${p.id}`, { credentials: [{ label: 'Host', username: 'u', secret: 's3cret' }] });
    expect(withCred.status).toBe(200);
    expect(JSON.stringify(withCred.body)).not.toContain('secretCipher');
    expect((await call(projects, viewer, 'POST', `/projects/${p.id}/credentials/${withCred.body.credentials[0].id}/reveal`)).status).toBe(403);
  });
});

describe('project list pagination and ordering', () => {
  it('pages newest-first without gaps or duplicates and supports filters and search', async () => {
    const col = await column();
    const other = await column();
    const made: any[] = [];
    for (let i = 0; i < 5; i++) { made.push(await project(col.id, { title: `Zebra ${i} ${newId().slice(-4)}`, tags: i % 2 ? ['odd'] : [] })); await new Promise((r) => setTimeout(r, 3)); }
    const otherP = await project(other.id, { title: 'Elsewhere' });
    // Unfiltered list: newest first across all columns.
    const all = (await drain('/projects', {}, admin, 3)).flat();
    expect(all.filter((id) => made.some((m) => m.id === id))).toEqual(made.map((m) => m.id).reverse());
    expect(all).toContain(otherP.id);
    expect(new Set(all).size).toBe(all.length);
    const pages = await drain('/projects', { columnId: col.id });
    expect(pages.map((p) => p.length)).toEqual([2, 2, 1]);
    // With columnId the list uses the column's rank order (same order as the board).
    expect(pages.flat()).toEqual(made.map((m) => m.id));
    expect((await drain('/projects', { columnId: col.id, tag: 'odd' }, admin, 100)).flat()).toEqual([made[1].id, made[3].id]);
    const found = (await call(projects, admin, 'GET', '/projects', undefined, { q: 'zebra' })).body.items;
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((p: any) => p.title.toLowerCase().startsWith('zebra'))).toBe(true);
    const big = await call(projects, admin, 'GET', '/projects', undefined, { limit: '5000' });
    expect(big.body.items.length).toBeLessThanOrEqual(100);
  });
});

describe('board pagination, move and reorder', () => {
  it('paginates each column independently in rank order', async () => {
    const a = await column(); const b = await column();
    const inA: string[] = [];
    for (let i = 0; i < 5; i++) inA.push((await project(a.id)).id);
    const inB = [(await project(b.id)).id];
    const board = (await call(projects, admin, 'GET', '/project-board', undefined, { limit: '2' })).body;
    const colA = board.columns.find((c: any) => c.id === a.id); const colB = board.columns.find((c: any) => c.id === b.id);
    expect(colA.cards.map((c: any) => c.id)).toEqual(inA.slice(0, 2));
    expect(colA.nextCursor).toBeTruthy();
    expect(colB.cards.map((c: any) => c.id)).toEqual(inB);
    expect(colB.nextCursor).toBeNull();
    const rest = (await drain(`/project-columns/${a.id}/projects`, {}, admin, 2)).flat();
    expect(rest).toEqual(inA);
    const next = (await call(projects, admin, 'GET', `/project-columns/${a.id}/projects`, undefined, { limit: '2', cursor: colA.nextCursor })).body;
    expect(next.items.map((c: any) => c.id)).toEqual(inA.slice(2, 4));
    const only = (await call(projects, admin, 'GET', '/project-board', undefined, { columnId: b.id })).body;
    expect(only.columns).toHaveLength(1);
  });
  it('moves between columns and reorders using beforeId', async () => {
    const a = await column(); const b = await column();
    const [p1, p2, p3] = [await project(a.id), await project(a.id), await project(a.id)];
    const q1 = await project(b.id); const q2 = await project(b.id);
    const ids = async (colId: string) => (await call(projects, admin, 'GET', `/project-columns/${colId}/projects`)).body.items.map((i: any) => i.id);
    expect(await ids(a.id)).toEqual([p1.id, p2.id, p3.id]);
    // reorder inside a column: p3 before p1
    expect((await call(projects, admin, 'POST', `/projects/${p3.id}/move`, { columnId: a.id, beforeId: p1.id })).status).toBe(200);
    expect(await ids(a.id)).toEqual([p3.id, p1.id, p2.id]);
    // between columns: p1 into B between q1 and q2
    const moved = await call(projects, admin, 'POST', `/projects/${p1.id}/move`, { columnId: b.id, beforeId: q2.id });
    expect(moved.body.columnId).toBe(b.id);
    expect(await ids(b.id)).toEqual([q1.id, p1.id, q2.id]);
    expect(await ids(a.id)).toEqual([p3.id, p2.id]);
    // no beforeId appends; moving the last card to the end is a no-op for order
    await call(projects, admin, 'POST', `/projects/${q1.id}/move`, { columnId: b.id });
    expect(await ids(b.id)).toEqual([p1.id, q2.id, q1.id]);
    // many moves to the head keep strict order
    for (const id of [p2.id, p3.id]) await call(projects, admin, 'POST', `/projects/${id}/move`, { columnId: b.id, beforeId: (await ids(b.id))[0] });
    expect(await ids(b.id)).toEqual([p3.id, p2.id, p1.id, q2.id, q1.id]);
    expect(await ids(a.id)).toEqual([]);
  });
  it('validates destination column and beforeId', async () => {
    const a = await column(); const b = await column();
    const p = await project(a.id); const inB = await project(b.id); const inA = await project(a.id);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: newId() })).status).toBe(404);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: b.id, beforeId: inA.id })).status).toBe(400);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: a.id, beforeId: newId() })).status).toBe(400);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: a.id, beforeId: p.id })).status).toBe(400);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: b.id, beforeId: inB.id })).status).toBe(200);
    expect((await call(projects, viewer, 'POST', `/projects/${p.id}/move`, { columnId: a.id })).status).toBe(403);
  });
});

describe('archive and unarchive', () => {
  it('removes archived projects from active lists, lists them in the archive, and restores them to the column end', async () => {
    const col = await column();
    const [p1, p2, p3] = [await project(col.id), await project(col.id), await project(col.id)];
    const archived = await call(projects, admin, 'POST', `/projects/${p1.id}/archive`, {});
    expect(archived.body).toMatchObject({ isArchived: true, version: 1 });
    expect(archived.body.archivedAt).toBeTruthy();
    expect((await call(projects, admin, 'POST', `/projects/${p1.id}/archive`, {})).body.version).toBe(1); // idempotent
    const active = (await drain('/projects', { columnId: col.id }, admin, 100)).flat();
    expect(active).not.toContain(p1.id);
    const board = (await call(projects, admin, 'GET', '/project-board')).body.columns.find((c: any) => c.id === col.id);
    expect(board.cards.map((c: any) => c.id)).toEqual([p2.id, p3.id]);
    expect((await call(projects, admin, 'GET', '/projects', undefined, { limit: '100' })).body.items.map((i: any) => i.id)).not.toContain(p1.id);
    expect((await call(projects, admin, 'POST', `/projects/${p1.id}/move`, { columnId: col.id })).status).toBe(409);
    await call(projects, admin, 'POST', `/projects/${p2.id}/archive`, {});
    const pages = await drain('/projects/archived', {}, admin, 1);
    const flat = pages.flat();
    expect(flat.indexOf(p2.id)).toBeLessThan(flat.indexOf(p1.id)); // newest archive first
    const restored = await call(projects, admin, 'POST', `/projects/${p1.id}/unarchive`, {});
    expect(restored.body).toMatchObject({ isArchived: false, archivedAt: null, columnId: col.id });
    expect((await call(projects, admin, 'GET', `/project-columns/${col.id}/projects`)).body.items.map((i: any) => i.id)).toEqual([p3.id, p1.id]);
    expect((await drain('/projects/archived', {}, admin, 100)).flat()).not.toContain(p1.id);
    expect((await call(projects, rep, 'POST', `/projects/${p3.id}/archive`, {})).status).toBe(403);
  });
  it('needs a destination when the original column is gone', async () => {
    const gone = await column(); const keep = await column();
    const p = await project(gone.id);
    await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {});
    expect((await call(projects, admin, 'DELETE', `/project-columns/${gone.id}`)).status).toBe(200);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/unarchive`, {})).status).toBe(409);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/unarchive`, { columnId: newId() })).status).toBe(404);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/unarchive`, { columnId: keep.id })).body.columnId).toBe(keep.id);
  });
});

describe('project events', () => {
  it('writes events for update, move, archive and unarchive', async () => {
    const a = await column(); const b = await column();
    const p = await project(a.id);
    await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'Changed', tags: ['x'] });
    await call(projects, admin, 'PATCH', `/projects/${p.id}`, { tags: ['x'] }); // no change -> no event
    await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: b.id });
    await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {});
    await call(projects, admin, 'POST', `/projects/${p.id}/unarchive`, {});
    const ev = await events(p.id);
    expect(ev.map((e) => e.type)).toEqual(['created', 'updated', 'moved', 'archived', 'unarchived']);
    expect(ev[1].changes.map((c: any) => c.field).sort()).toEqual(['tags', 'title']);
    expect(ev[2]).toMatchObject({ actorId: admin.user.id, meta: { fromColumnId: a.id, toColumnId: b.id } });
    expect(ev[2].changes).toEqual([{ field: 'columnId', from: a.id, to: b.id }]);
    expect(ev[3].changes).toEqual([{ field: 'isArchived', from: false, to: true }]);
  });
  it('writes no event when the transaction fails', async () => {
    const p = await project((await column()).id);
    await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'ok' });
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'stale', version: 0 })).status).toBe(409);
    expect((await events(p.id)).map((e) => e.type)).toEqual(['created', 'updated']);
  });
});

describe('soft delete', () => {
  it('hides deleted projects everywhere and strips index keys', async () => {
    const col = await column();
    const p = await project(col.id, { title: 'Doomed project' });
    const keep = await project(col.id);
    expect((await call(projects, rep, 'DELETE', `/projects/${p.id}`)).status).toBe(403);
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);
    expect((await call(projects, admin, 'GET', `/projects/${p.id}`)).status).toBe(404);
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'x' })).status).toBe(404);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {})).status).toBe(404);
    expect((await drain('/projects', {}, admin, 100)).flat()).not.toContain(p.id);
    expect((await drain('/projects', { columnId: col.id }, admin, 100)).flat()).toEqual([keep.id]);
    expect((await call(projects, admin, 'GET', '/projects', undefined, { q: 'doomed' })).body.items).toEqual([]);
    expect((await call(projects, admin, 'GET', '/project-board')).body.columns.find((c: any) => c.id === col.id).cards.map((c: any) => c.id)).toEqual([keep.id]);
    const raw = (await scanAll(tables.projects)).find((r) => r.id === p.id && r.deletedAt);
    expect(raw).toBeTruthy();
    expect(Object.keys(raw!).filter((k) => /^GSI[1-5]/.test(k))).toEqual([]);
    expect((await events(p.id)).map((e) => e.type)).toContain('deleted');
  });
  it('deleting a project soft-deletes its tasks', async () => {
    const p = await project((await column()).id);
    const t = await task(p.id);
    await call(projects, admin, 'DELETE', `/projects/${p.id}`);
    expect((await call(projects, admin, 'GET', `/project-tasks/${t.id}`)).status).toBe(404);
    expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { status: 'all' })).body.items.map((i: any) => i.id)).not.toContain(t.id);
  });
});

describe('project tasks', () => {
  it('creates, reads, updates and deletes a task', async () => {
    const p = await project((await column()).id);
    const col = await column('Phase 1');
    const t = await task(p.id, { subject: 'Write brief', phaseId: col.id, dueDate: '2026-03-10', startDate: '2026-03-01', priority: 'high', assigneeIds: [rep.user.id] });
    expect(t).toMatchObject({ projectId: p.id, subject: 'Write brief', done: false, priority: 'high', phaseId: col.id, groupId: null, assigneeIds: [rep.user.id], version: 0 });
    expect((await call(projects, rep, 'GET', `/project-tasks/${t.id}`)).body.id).toBe(t.id);
    const upd = await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { subject: 'Write the brief', priority: null, assigneeIds: [], version: 0 });
    expect(upd.body).toMatchObject({ subject: 'Write the brief', priority: null, assigneeIds: [], dueDate: '2026-03-10', version: 1 });
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { subject: 'stale', version: 0 })).status).toBe(409);
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { startDate: '2026-04-01' })).status).toBe(400);
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { projectId: newId() })).body.projectId).toBe(p.id); // projectId is immutable
    expect((await call(projects, admin, 'DELETE', `/project-tasks/${t.id}`)).status).toBe(200);
    expect((await call(projects, admin, 'GET', `/project-tasks/${t.id}`)).status).toBe(404);
    expect((await call(projects, admin, 'DELETE', `/project-tasks/${t.id}`)).status).toBe(404);
    expect((await events(t.id)).map((e) => e.type)).toEqual(['created', 'updated', 'deleted']);
  });
  it('validates references and input', async () => {
    const p = await project((await column()).id);
    const post = (b: Record<string, unknown>) => call(projects, admin, 'POST', '/project-tasks', b);
    expect((await post({ subject: 'x', projectId: newId() })).status).toBe(404);
    expect((await post({ subject: 'x', projectId: 'bad' })).status).toBe(400);
    expect((await post({ projectId: p.id })).status).toBe(400);
    expect((await post({ projectId: p.id, subject: 'x', phaseId: newId() })).status).toBe(404);
    expect((await post({ projectId: p.id, subject: 'x', assigneeIds: [newId()] })).status).toBe(404);
    expect((await post({ projectId: p.id, subject: 'x', priority: 'urgent' })).status).toBe(400);
    expect((await post({ projectId: p.id, subject: 'x', startDate: '2026-02-02', dueDate: '2026-02-01' })).status).toBe(400);
    expect((await post({ projectId: p.id, subject: 'x', dueDate: '2026-13-01' })).status).toBe(400);
    expect((await post({ projectId: p.id, subject: 'x', assigneeIds: Array.from({ length: 11 }, () => newId()) })).status).toBe(400);
    await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {});
    expect((await post({ projectId: p.id, subject: 'x' })).status).toBe(409);
    expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { projectId: newId() })).status).toBe(404);
    expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { priority: 'nope' })).status).toBe(400);
    expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { dueFrom: '2026-05-02', dueTo: '2026-05-01' })).status).toBe(400);
  });
  it('marks done/undone idempotently with version checks', async () => {
    const p = await project((await column()).id);
    const t = await task(p.id);
    const done = await call(projects, admin, 'POST', `/project-tasks/${t.id}/done`, {});
    expect(done.body).toMatchObject({ done: true, version: 1 });
    expect(done.body.doneAt).toBeTruthy();
    expect((await call(projects, admin, 'POST', `/project-tasks/${t.id}/done`, {})).body.version).toBe(1);
    expect((await call(projects, admin, 'POST', `/project-tasks/${t.id}/undone`, { version: 0 })).status).toBe(409);
    const undone = await call(projects, admin, 'POST', `/project-tasks/${t.id}/undone`, { version: 1 });
    expect(undone.body).toMatchObject({ done: false, doneAt: null, version: 2 });
    expect((await call(projects, viewer, 'POST', `/project-tasks/${t.id}/done`, {})).status).toBe(403);
  });
  it('paginates and filters by status, priority, assignee, project, phase and due window', async () => {
    const pA = await project((await column()).id); const pB = await project((await column()).id);
    const ph1 = await column('P1'); const ph2 = await column('P2');
    const u1 = (await makeUser('rep')).user.id; const u2 = (await makeUser('rep')).user.id;
    const mk = (projectId: string, extra: Record<string, unknown>) => task(projectId, extra);
    const t1 = await mk(pA.id, { subject: 'a1', dueDate: '2026-06-01', priority: 'high', phaseId: ph1.id, assigneeIds: [u1] });
    const t2 = await mk(pA.id, { subject: 'a2', dueDate: '2026-06-10', priority: 'low', phaseId: ph2.id, assigneeIds: [u1, u2] });
    const t3 = await mk(pA.id, { subject: 'a3', dueDate: '2026-07-01', priority: 'high', phaseId: ph1.id, assigneeIds: [u2] });
    const t4 = await mk(pA.id, { subject: 'a4', priority: 'medium' }); // undated, unassigned
    const t5 = await mk(pB.id, { subject: 'b1', dueDate: '2026-06-05', priority: 'high', assigneeIds: [u1] });
    await call(projects, admin, 'POST', `/project-tasks/${t3.id}/done`, {});
    const ids = async (q: Record<string, string>, limit = 100) => (await drain('/project-tasks', q, admin, limit)).flat();

    expect(await ids({ projectId: pA.id })).toEqual([t1.id, t2.id, t4.id]);                 // default status=open, due asc, undated last
    expect(await ids({ projectId: pA.id, status: 'done' })).toEqual([t3.id]);
    expect(await ids({ projectId: pA.id, status: 'all' })).toEqual([t1.id, t2.id, t4.id, t3.id]);
    expect(await ids({ projectId: pA.id, status: 'all' }, 1)).toEqual([t1.id, t2.id, t4.id, t3.id]); // page size 1 crosses the open/done boundary
    expect(await ids({ projectId: pA.id, status: 'all' }, 3)).toEqual([t1.id, t2.id, t4.id, t3.id]);
    expect(await ids({ projectId: pA.id, priority: 'high', status: 'all' })).toEqual([t1.id, t3.id]);
    expect(await ids({ projectId: pA.id, phaseId: ph1.id, status: 'all' })).toEqual([t1.id, t3.id]);
    expect(await ids({ assigneeId: u1 })).toEqual([t1.id, t5.id, t2.id]);
    expect(await ids({ assigneeId: u2, status: 'all' })).toEqual([t2.id, t3.id]);
    expect(await ids({ assigneeId: u1 }, 1)).toEqual([t1.id, t5.id, t2.id]);
    expect(await ids({ assigneeId: u1, projectId: pB.id })).toEqual([t5.id]);
    expect(await ids({ assigneeId: u1, priority: 'low' })).toEqual([t2.id]);
    expect(await ids({ projectId: pA.id, status: 'all', dueFrom: '2026-06-05', dueTo: '2026-06-30' })).toEqual([t2.id]);
    expect(await ids({ projectId: pA.id, status: 'all', dueFrom: '2026-06-10' })).toEqual([t2.id, t3.id]);   // undated tasks never match a window
    expect(await ids({ projectId: pA.id, status: 'all', dueTo: '2026-06-01' })).toEqual([t1.id]);
    expect(await ids({ assigneeId: u1, dueFrom: '2026-06-02', dueTo: '2026-06-09' })).toEqual([t5.id]);
    const mine = (await call(projects, { ...admin, user: { ...admin.user, id: u1 } }, 'GET', '/project-tasks', undefined, { assigneeId: 'me' })).body.items.map((i: any) => i.id);
    expect(mine).toEqual([t1.id, t5.id, t2.id]);
    const everyone = await ids({ status: 'all' });
    for (const t of [t1, t2, t3, t4, t5]) expect(everyone).toContain(t.id);
    expect(new Set(everyone).size).toBe(everyone.length);
  });
  it('moves a task between assignee indexes when assignees or done state change', async () => {
    const p = await project((await column()).id);
    const u1 = (await makeUser('rep')).user.id; const u2 = (await makeUser('rep')).user.id;
    const t = await task(p.id, { assigneeIds: [u1] });
    const forUser = async (u: string, status = 'all') => (await call(projects, admin, 'GET', '/project-tasks', undefined, { assigneeId: u, status })).body.items.map((i: any) => i.id);
    await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { assigneeIds: [u2] });
    expect(await forUser(u1)).toEqual([]); expect(await forUser(u2)).toEqual([t.id]);
    await call(projects, admin, 'POST', `/project-tasks/${t.id}/done`, {});
    expect(await forUser(u2, 'open')).toEqual([]); expect(await forUser(u2, 'done')).toEqual([t.id]);
    await call(projects, admin, 'DELETE', `/project-tasks/${t.id}`);
    expect(await forUser(u2)).toEqual([]);
    const links = (await scanAll(tables.projectTasks)).filter((r) => r.taskId === t.id);
    expect(links).toEqual([]);
  });
});

describe('progress', () => {
  it('computes zero-task, partial and all-done progress from task completion', async () => {
    const p = await project((await column()).id);
    expect((await getProject(p.id)).progress).toEqual({ source: 'tasks', done: 0, total: 0, percent: 0 });
    const [t1, t2, t3] = [await task(p.id), await task(p.id), await task(p.id)];
    expect((await getProject(p.id)).progress).toEqual({ source: 'tasks', done: 0, total: 3, percent: 0 });
    await call(projects, admin, 'POST', `/project-tasks/${t1.id}/done`, {});
    expect((await getProject(p.id)).progress).toEqual({ source: 'tasks', done: 1, total: 3, percent: 33 });
    await call(projects, admin, 'POST', `/project-tasks/${t2.id}/done`, {});
    expect((await getProject(p.id)).progress.percent).toBe(67);
    await call(projects, admin, 'POST', `/project-tasks/${t3.id}/done`, {});
    expect((await getProject(p.id)).progress).toEqual({ source: 'tasks', done: 3, total: 3, percent: 100 });
    await call(projects, admin, 'POST', `/project-tasks/${t3.id}/undone`, {});
    expect((await getProject(p.id)).progress.done).toBe(2);
    await call(projects, admin, 'DELETE', `/project-tasks/${t1.id}`);   // deleting a done task removes it from both counts
    expect((await getProject(p.id)).progress).toEqual({ source: 'tasks', done: 1, total: 2, percent: 50 });
    await call(projects, admin, 'DELETE', `/project-tasks/${t2.id}`);
    await call(projects, admin, 'DELETE', `/project-tasks/${t3.id}`);
    expect((await getProject(p.id)).progress).toEqual({ source: 'tasks', done: 0, total: 0, percent: 0 });
  });
  it('counts a task created already done, and survives concurrent completions', async () => {
    const p = await project((await column()).id);
    await task(p.id, { done: true });
    const ts = await Promise.all([1, 2, 3, 4].map(() => task(p.id)));
    await Promise.all(ts.map((t) => call(projects, admin, 'POST', `/project-tasks/${t.id}/done`, {})));
    expect((await getProject(p.id)).progress).toEqual({ source: 'tasks', done: 5, total: 5, percent: 100 });
    expect((await getProject(p.id)).version).toBe(0); // counters never bump the user-facing version
  });
  it('uses exactly one source, selected by progressSource', async () => {
    const p = await project((await column()).id, { progressSource: 'checklist', checklist: [{ text: 'a', done: true }, { text: 'b', done: false }] });
    await task(p.id, { done: true });
    expect((await getProject(p.id)).progress).toEqual({ source: 'checklist', done: 1, total: 2, percent: 50 });
    const switched = await call(projects, admin, 'PATCH', `/projects/${p.id}`, { progressSource: 'tasks' });
    expect(switched.body.progress).toEqual({ source: 'tasks', done: 1, total: 1, percent: 100 });
    expect((await call(projects, admin, 'POST', '/projects', { title: 'x', columnId: p.columnId, progressSource: 'both' })).status).toBe(400);
  });
  it('computeProgress is deterministic for edge inputs', () => {
    const base = { progressSource: 'tasks' as const, taskCount: 0, doneTaskCount: 0, checklist: [] };
    expect(computeProgress(base).percent).toBe(0);
    expect(computeProgress({ ...base, taskCount: 3, doneTaskCount: 3 }).percent).toBe(100);
    expect(computeProgress({ ...base, taskCount: 3, doneTaskCount: 9 }).percent).toBe(100); // never above 100
    expect(computeProgress({ ...base, taskCount: 8, doneTaskCount: 1 }).percent).toBe(13);
    expect(computeProgress({ ...base, progressSource: 'checklist' }).percent).toBe(0);
  });
});

describe('permissions and tenant isolation', () => {
  it('enforces read/write/delete permissions on projects and tasks', async () => {
    const col = await column(); const p = await project(col.id); const t = await task(p.id);
    for (const user of [rep, viewer]) {
      expect((await call(projects, user, 'GET', `/projects/${p.id}`)).status).toBe(200);
      expect((await call(projects, user, 'GET', '/project-tasks')).status).toBe(200);
      expect((await call(projects, user, 'GET', '/project-board')).status).toBe(200);
      expect((await call(projects, user, 'POST', '/projects', { title: 'x', columnId: col.id })).status).toBe(403);
      expect((await call(projects, user, 'POST', '/project-tasks', { projectId: p.id, subject: 'x' })).status).toBe(403);
      expect((await call(projects, user, 'PATCH', `/project-tasks/${t.id}`, { subject: 'y' })).status).toBe(403);
      expect((await call(projects, user, 'POST', `/project-tasks/${t.id}/done`, {})).status).toBe(403);
      expect((await call(projects, user, 'DELETE', `/project-tasks/${t.id}`)).status).toBe(403);
      expect((await call(projects, user, 'POST', `/projects/${p.id}/unarchive`, {})).status).toBe(403);
    }
    expect((await getProject(p.id)).taskCount).toBe(1);
  });
  it('keeps projects, tasks, lists and writes inside the caller tenant', async () => {
    const col = await column(); const p = await project(col.id, { title: 'Tenant A only' }); const t = await task(p.id, { assigneeIds: [rep.user.id] });
    const colB = (await call(projects, outsider, 'POST', '/project-columns', { name: 'B col' })).body;
    expect((await call(projects, outsider, 'GET', `/projects/${p.id}`)).status).toBe(404);
    expect((await call(projects, outsider, 'PATCH', `/projects/${p.id}`, { title: 'hax' })).status).toBe(404);
    expect((await call(projects, outsider, 'DELETE', `/projects/${p.id}`)).status).toBe(404);
    expect((await call(projects, outsider, 'POST', `/projects/${p.id}/archive`, {})).status).toBe(404);
    expect((await call(projects, outsider, 'POST', `/projects/${p.id}/move`, { columnId: colB.id })).status).toBe(404);
    expect((await call(projects, outsider, 'GET', `/project-tasks/${t.id}`)).status).toBe(404);
    expect((await call(projects, outsider, 'PATCH', `/project-tasks/${t.id}`, { subject: 'hax' })).status).toBe(404);
    expect((await call(projects, outsider, 'POST', `/project-tasks/${t.id}/done`, {})).status).toBe(404);
    expect((await call(projects, outsider, 'DELETE', `/project-tasks/${t.id}`)).status).toBe(404);
    expect((await call(projects, outsider, 'POST', '/project-tasks', { projectId: p.id, subject: 'x' })).status).toBe(404);
    expect((await call(projects, outsider, 'POST', '/projects', { title: 'x', columnId: col.id })).status).toBe(404);
    expect((await call(projects, outsider, 'GET', '/projects', undefined, { limit: '100' })).body.items).toEqual([]);
    expect((await call(projects, outsider, 'GET', '/projects', undefined, { q: 'tenant' })).body.items).toEqual([]);
    expect((await call(projects, outsider, 'GET', '/project-tasks', undefined, { status: 'all' })).body.items).toEqual([]);
    expect((await call(projects, outsider, 'GET', '/project-tasks', undefined, { assigneeId: rep.user.id, status: 'all' })).body.items).toEqual([]);
    expect((await call(projects, outsider, 'GET', '/project-board')).body.columns.flatMap((c: any) => c.cards)).toEqual([]);
    expect((await getProject(p.id)).title).toBe('Tenant A only');
    expect((await call(projects, admin, 'GET', `/project-tasks/${t.id}`)).body.subject).toBe(t.subject);
  });
});

// ---- Review fixes: lifecycle races, link writes, tenant-safe column references ---------------------------------------
const inA = <T>(fn: () => Promise<T>) => runWithTenant('test-tenant', fn);
const rawTasks = async (projectId: string) => (await scanAll(tables.projectTasks)).filter((r) => r.projectId === projectId && r.subject !== undefined);
const rawProject = async (id: string) => (await scanAll(tables.projects)).find((r) => r.id === id && r.title !== undefined)!;
const status = (e: unknown) => (e as { status?: number }).status;
/** The project's counters must equal what its non-deleted task rows say. */
async function expectCountersMatch(projectId: string) {
  const live = (await rawTasks(projectId)).filter((t) => !t.deletedAt);
  const pr = await rawProject(projectId);
  expect({ total: pr.taskCount, done: pr.doneTaskCount }).toEqual({ total: live.length, done: live.filter((t) => t.done).length });
}
const expectNoIndexKeys = (row: Record<string, any>) => expect(Object.keys(row).filter((k) => /^GSI[1-5]/.test(k))).toEqual([]);

describe('lifecycle races: task mutations vs project archive/delete', () => {
  it('rejects a task update that was read before the project was archived', async () => {
    const p = await project((await column()).id); const t = await task(p.id);
    const stale = await inA(() => getTask(t.id));
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {})).status).toBe(200);
    await expect(inA(() => updateTask(stale, { subject: 'late edit' }, admin.user.id))).rejects.toMatchObject({ status: 409 });
    await expect(inA(() => updateTask(stale, { done: true }, admin.user.id))).rejects.toMatchObject({ status: 409 });
    await expect(inA(() => deleteTask(stale, admin.user.id))).rejects.toMatchObject({ status: 409 });
    const row = (await rawTasks(p.id))[0]!;
    expect(row).toMatchObject({ subject: t.subject, done: false, version: 0, deletedAt: null });
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { subject: 'x' })).status).toBe(409);
    expect((await call(projects, admin, 'DELETE', `/project-tasks/${t.id}`)).status).toBe(409);
    await expectCountersMatch(p.id);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/unarchive`, {})).status).toBe(200);
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { subject: 'ok now' })).status).toBe(200);
  });
  it('rejects stale task writes after project deletion and never resurrects index keys', async () => {
    const p = await project((await column()).id); const t = await task(p.id, { assigneeIds: [rep.user.id] }); const t2 = await task(p.id, { done: true });
    const stale = await inA(() => getTask(t.id));
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);
    await expect(inA(() => updateTask(stale, { subject: 'zombie' }, admin.user.id))).rejects.toMatchObject({ status: 409 });
    await expect(inA(() => deleteTask(stale, admin.user.id))).rejects.toMatchObject({ status: 409 });
    for (const row of await rawTasks(p.id)) { expect(row.deletedAt).toBeTruthy(); expectNoIndexKeys(row); }
    expect((await scanAll(tables.projectTasks)).filter((r) => r.taskId === t.id)).toEqual([]);
    expect((await call(projects, admin, 'POST', '/project-tasks', { projectId: p.id, subject: 'x' })).status).toBe(404);
    expect((await call(projects, admin, 'GET', `/project-tasks/${t2.id}`)).status).toBe(404);
    expect(await rawProject(p.id)).toMatchObject({ taskCount: 0, doneTaskCount: 0 });
  });
  it('blocks every task mutation once deletion has begun, and the delete can be retried to completion', async () => {
    const p = await project((await column()).id); const t = await task(p.id); const t2 = await task(p.id);
    const stale = await inA(() => getTask(t.id));
    await inA(async () => { await beginProjectDelete(await projectRepo.require(p.id)); });   // simulates a delete that stopped after step 1
    expect((await rawProject(p.id)).deleteStartedAt).toBeTruthy();
    await expect(inA(() => updateTask(stale, { subject: 'late' }, admin.user.id))).rejects.toMatchObject({ status: 409 });
    await expect(inA(() => deleteTask(stale, admin.user.id))).rejects.toMatchObject({ status: 409 });
    expect((await call(projects, admin, 'POST', '/project-tasks', { projectId: p.id, subject: 'x' })).status).toBe(404);
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${t2.id}`, { subject: 'x' })).status).toBe(404);
    expect((await call(projects, admin, 'GET', `/projects/${p.id}`)).status).toBe(404);
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'x' })).status).toBe(404);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {})).status).toBe(404);
    expect((await rawTasks(p.id)).every((r) => !r.deletedAt)).toBe(true);
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);       // retry resumes
    expect((await rawTasks(p.id)).every((r) => r.deletedAt)).toBe(true);
    expect(await rawProject(p.id)).toMatchObject({ deletedAt: expect.any(String), taskCount: 0, doneTaskCount: 0 });
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(404);   // once finished, the project is simply gone
  });
  it('archive racing task creation never leaves a task the counters do not know about', async () => {
    for (let round = 0; round < 6; round++) {
      const p = await project((await column()).id);
      const results = await Promise.all([
        call(projects, admin, 'POST', `/projects/${p.id}/archive`, {}),
        ...Array.from({ length: 6 }, (_, i) => call(projects, admin, 'POST', '/project-tasks', { projectId: p.id, subject: `r${round}-${i}`, done: i % 2 === 0 })),
      ]);
      expect(results[0]!.status).toBe(200);
      const created = results.slice(1).filter((r) => r.status === 201);
      expect(results.slice(1).every((r) => r.status === 201 || r.status === 409)).toBe(true);
      const final = await getProject(p.id);
      expect(final.isArchived).toBe(true);
      expect(final.taskCount).toBe(created.length);
      expect(final.progress.total).toBe(created.length);
      expect((await rawTasks(p.id)).filter((r) => !r.deletedAt)).toHaveLength(created.length);
      await expectCountersMatch(p.id);
      expect((await call(projects, admin, 'POST', '/project-tasks', { projectId: p.id, subject: 'after' })).status).toBe(409);
    }
  });
  it('project deletion racing task create/update/delete ends with nothing visible and zero counters', async () => {
    for (let round = 0; round < 5; round++) {
      const p = await project((await column()).id);
      const [a, b, c] = [await task(p.id), await task(p.id, { done: true }), await task(p.id)];
      const results = await Promise.all([
        call(projects, admin, 'DELETE', `/projects/${p.id}`),
        call(projects, admin, 'PATCH', `/project-tasks/${a.id}`, { subject: 'edit' }),
        call(projects, admin, 'POST', `/project-tasks/${c.id}/done`, {}),
        call(projects, admin, 'DELETE', `/project-tasks/${b.id}`),
        ...Array.from({ length: 4 }, (_, i) => call(projects, admin, 'POST', '/project-tasks', { projectId: p.id, subject: `n${i}` })),
      ]);
      expect(results[0]!.status).toBe(200);
      expect(results.slice(1).every((r) => [200, 201, 404, 409].includes(r.status))).toBe(true);
      expect((await call(projects, admin, 'GET', `/projects/${p.id}`)).status).toBe(404);
      const rows = await rawTasks(p.id);
      for (const row of rows) { expect(row.deletedAt).toBeTruthy(); expectNoIndexKeys(row); }
      expect(await rawProject(p.id)).toMatchObject({ taskCount: 0, doneTaskCount: 0 });
      expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { status: 'all', limit: '100' })).body.items.filter((i: any) => i.projectId === p.id)).toEqual([]);
    }
  });
  it('keeps counters exact when updates and deletes of the same task race, and never resurrects a deleted task', async () => {
    for (let round = 0; round < 5; round++) {
      const p = await project((await column()).id); const t = await task(p.id, { assigneeIds: [rep.user.id] });
      const stale = await inA(() => getTask(t.id));
      const settled = await Promise.allSettled([
        inA(() => updateTask(stale, { done: true }, admin.user.id)),
        inA(() => deleteTask(stale, admin.user.id)),
        inA(() => updateTask(stale, { subject: 'other writer' }, admin.user.id)),
      ]);
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);           // all three carry version 0: exactly one wins
      for (const r of settled) if (r.status === 'rejected') expect(status(r.reason)).toBe(409);
      await expectCountersMatch(p.id);
      const row = (await rawTasks(p.id))[0]!;
      if (row.deletedAt) expectNoIndexKeys(row); else expect(row.GSI4PK).toBeTruthy();
    }
  });
  it('counts a task once when two deletes race', async () => {
    const p = await project((await column()).id); const t = await task(p.id, { done: true }); await task(p.id);
    const rs = await Promise.all([1, 2, 3].map(() => call(projects, admin, 'DELETE', `/project-tasks/${t.id}`)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status !== 200).every((r) => r.status === 404 || r.status === 409)).toBe(true);
    expect(await rawProject(p.id)).toMatchObject({ taskCount: 1, doneTaskCount: 0 });
    await expectCountersMatch(p.id);
  });
  it('keeps project optimistic versioning intact alongside the lifecycle guard', async () => {
    const p = await project((await column()).id);
    await task(p.id);
    expect((await getProject(p.id)).version).toBe(0);                                     // task writes do not bump the project version
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'v1', version: 0 })).status).toBe(200);
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'stale', version: 0 })).status).toBe(409);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/archive`, { version: 0 })).status).toBe(409);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/archive`, { version: 1 })).status).toBe(200);
  });
});

describe('assignee link writes and transaction size', () => {
  const base = { id: 'T', projectId: 'P', phaseId: null, groupId: null, subject: 's', done: false, doneAt: null, startDate: null, dueDate: '2026-01-01', priority: null, notesCount: 0, version: 0, assigneeIds: ['u1', 'u2'] } as any;
  it('plans no link writes unless the assignee set or an indexed value changed', () => {
    expect(planAssigneeLinks(base, { ...base, subject: 'renamed' })).toEqual({ put: [], remove: [] });
    expect(planAssigneeLinks(base, { ...base, assigneeIds: ['u2', 'u1', 'u2'] })).toEqual({ put: [], remove: [] });          // order/duplicates are not a change
    expect(planAssigneeLinks(base, { ...base, assigneeIds: ['u1', 'u2', 'u3'] })).toEqual({ put: ['u3'], remove: [] });
    expect(planAssigneeLinks(base, { ...base, assigneeIds: ['u2'] })).toEqual({ put: [], remove: ['u1'] });
    expect(planAssigneeLinks(base, { ...base, assigneeIds: ['u2', 'u3'] })).toEqual({ put: ['u3'], remove: ['u1'] });
    expect(planAssigneeLinks(base, { ...base, done: true })).toEqual({ put: ['u1', 'u2'], remove: [] });                     // index partition moves
    expect(planAssigneeLinks(base, { ...base, done: true, assigneeIds: ['u2'] })).toEqual({ put: ['u2'], remove: ['u1'] });
    // links carry the due date (sort key), priority and phase, so changing those must refresh them or the assignee list goes stale
    expect(planAssigneeLinks(base, { ...base, dueDate: '2026-02-02' }).put).toEqual(['u1', 'u2']);
    expect(planAssigneeLinks(base, { ...base, priority: 'high' }).put).toEqual(['u1', 'u2']);
    expect(planAssigneeLinks({ ...base, assigneeIds: [] }, { ...base, assigneeIds: [], done: true })).toEqual({ put: [], remove: [] });
  });
  it('writes link rows only when needed (verified against the stored rows)', async () => {
    const p = await project((await column()).id);
    const [u1, u2, u3] = [(await makeUser('rep')).user.id, (await makeUser('rep')).user.id, (await makeUser('rep')).user.id];
    const t = await task(p.id, { assigneeIds: [u1, u2], dueDate: '2026-05-05' });
    const link = async (u: string) => (await scanAll(tables.projectTasks)).find((r) => r.taskId === t.id && r.userId === u);
    const mark = (u: string) => inA(() => doc.send(new UpdateCommand({ TableName: tables.projectTasks, Key: { PK: `PTASK#${t.id}`, SK: `ASSIGNEE#${u}` }, UpdateExpression: 'SET marker = :m', ExpressionAttributeValues: { ':m': 1 } })));
    const patch = async (b: Record<string, unknown>) => expect((await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, b)).status).toBe(200);
    await mark(u1); await mark(u2);                                          // a rewrite (Put) would erase the marker
    await patch({ subject: 'renamed', groupId: newId() });
    expect((await link(u1))?.marker).toBe(1); expect((await link(u2))?.marker).toBe(1);
    await patch({ assigneeIds: [u2, u1, u1] });
    expect((await link(u1))?.marker).toBe(1); expect((await link(u2))?.marker).toBe(1);
    await patch({ assigneeIds: [u1, u2, u3] });                              // only u3 is new
    expect((await link(u1))?.marker).toBe(1); expect((await link(u2))?.marker).toBe(1); expect(await link(u3)).toMatchObject({ GSI1SK: expect.stringContaining('2026-05-05') });
    await patch({ assigneeIds: [u1, u3] });                                  // u2 removed
    expect(await link(u2)).toBeUndefined(); expect((await link(u1))?.marker).toBe(1);
    await call(projects, admin, 'POST', `/project-tasks/${t.id}/done`, {});  // done flips the index partition: links refreshed
    expect((await link(u1))?.marker).toBeUndefined();
    expect((await link(u1))?.done).toBe(true);
    const open = (await call(projects, admin, 'GET', '/project-tasks', undefined, { assigneeId: u1 })).body.items;
    const done = (await call(projects, admin, 'GET', '/project-tasks', undefined, { assigneeId: u1, status: 'done' })).body.items;
    expect([open.length, done.map((i: any) => i.id)]).toEqual([0, [t.id]]);
    await patch({ dueDate: '2026-09-09' });                                  // sort key change: links refreshed
    expect((await link(u3))?.GSI1SK).toContain('2026-09-09');
  });
  it('validates the transaction item count before submitting', () => {
    expect(() => assertTxSize(new Array(100).fill(0))).not.toThrow();
    expect(() => assertTxSize(new Array(101).fill(0))).toThrowError(/more than the 100/);
    try { assertTxSize(new Array(101).fill(0)); } catch (e) { expect(status(e)).toBe(400); }
    // With the 10-assignee cap the worst real update is 1 task + 10 puts + 10 deletes + guard + event = 23 items, so the
    // limit cannot be reached through valid input; the guard exists so a future cap change fails loudly instead of in DynamoDB.
  });
});

describe('tenant-safe column / phase references', () => {
  it('rejects a column that belongs to another tenant on every route that takes a column id', async () => {
    const colA = await column(); const p = await project(colA.id); const t = await task(p.id);
    const colB = (await call(projects, outsider, 'POST', '/project-columns', { name: 'Tenant B column' })).body;
    expect(colB.id).toBeTruthy();
    // task phase: create + update
    expect((await call(projects, admin, 'POST', '/project-tasks', { projectId: p.id, subject: 'x', phaseId: colB.id })).status).toBe(404);
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${t.id}`, { phaseId: colB.id })).status).toBe(404);
    expect((await call(projects, admin, 'GET', `/project-tasks/${t.id}`)).body.phaseId).toBeNull();
    // project create / move / unarchive / column reads
    expect((await call(projects, admin, 'POST', '/projects', { title: 'x', columnId: colB.id })).status).toBe(404);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/move`, { columnId: colB.id })).status).toBe(404);
    await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {});
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/unarchive`, { columnId: colB.id })).status).toBe(404);
    expect((await getProject(p.id)).isArchived).toBe(true);
    expect((await call(projects, admin, 'GET', `/project-columns/${colB.id}/projects`)).status).toBe(404);
    expect((await call(projects, admin, 'PATCH', `/project-columns/${colB.id}`, { name: 'hijack' })).status).toBe(404);
    expect((await call(projects, admin, 'DELETE', `/project-columns/${colB.id}`)).status).toBe(404);
    expect((await call(projects, admin, 'GET', '/project-board', undefined, { columnId: colB.id })).body.columns).toEqual([]);
    expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { phaseId: colB.id, status: 'all' })).body.items).toEqual([]);
    expect((await call(projects, outsider, 'GET', '/project-board')).body.columns.find((c: any) => c.id === colB.id)?.name).toBe('Tenant B column');   // tenant B's column is untouched
    // the same column id is perfectly valid for tenant B itself
    const pB = (await call(projects, outsider, 'POST', '/projects', { title: 'B project', columnId: colB.id })).body;
    expect((await call(projects, outsider, 'POST', '/project-tasks', { projectId: pB.id, subject: 'b', phaseId: colB.id })).status).toBe(201);
    // and tenant B cannot use tenant A's column
    expect((await call(projects, outsider, 'POST', '/project-tasks', { projectId: pB.id, subject: 'b2', phaseId: colA.id })).status).toBe(404);
  });
});

describe('review round 3: archived parent, comments, collections, cascade limit', () => {
  it('does not expose or mutate tasks of an archived project through any task route', async () => {
    const p = await project((await column()).id);
    const t = await task(p.id, { assigneeIds: [rep.user.id] }); const t2 = await task(p.id, { done: true });
    const before = await rawTasks(p.id); const counters = await rawProject(p.id);
    await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {});
    for (const [m, path, body] of [
      ['GET', `/project-tasks/${t.id}`], ['PATCH', `/project-tasks/${t.id}`, { subject: 'x' }], ['POST', `/project-tasks/${t.id}/done`, {}],
      ['POST', `/project-tasks/${t2.id}/undone`, {}], ['DELETE', `/project-tasks/${t.id}`], ['GET', '/project-tasks'],
    ] as const) {
      const res = await call(projects, admin, m, path === '/project-tasks' ? `${path}` : path, body, path === '/project-tasks' ? { projectId: p.id, status: 'all' } : {});
      expect([m, path, res.status]).toEqual([m, path, 409]);
      expect(JSON.stringify(res.body)).not.toContain(t.subject);
    }
    const after = await rawTasks(p.id);
    expect(after.map((r) => [r.id, r.subject, r.done, r.version, r.deletedAt]).sort()).toEqual(before.map((r) => [r.id, r.subject, r.done, r.version, r.deletedAt]).sort());
    expect(await rawProject(p.id)).toMatchObject({ taskCount: counters.taskCount, doneTaskCount: counters.doneTaskCount });
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/unarchive`, {})).status).toBe(200);
    expect((await call(projects, admin, 'GET', `/project-tasks/${t.id}`)).status).toBe(200);
    // deleting an archived project still cascades its tasks
    await call(projects, admin, 'POST', `/projects/${p.id}/archive`, {});
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);
    expect((await rawTasks(p.id)).every((r) => r.deletedAt)).toBe(true);
    expect(await rawProject(p.id)).toMatchObject({ taskCount: 0, doneTaskCount: 0 });
  });

  it('hides comments while deletion is in progress, and the retry completes', async () => {
    const p = await project((await column()).id);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/comments`, { content: 'hello' })).status).toBe(201);
    expect((await call(projects, admin, 'GET', `/projects/${p.id}/comments`)).body.items).toHaveLength(1);
    await inA(async () => { await beginProjectDelete(await projectRepo.require(p.id)); });
    expect((await call(projects, admin, 'GET', `/projects/${p.id}/comments`)).status).toBe(404);
    expect((await call(projects, admin, 'POST', `/projects/${p.id}/comments`, { content: 'late' })).status).toBe(404);
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);
    expect((await call(projects, admin, 'GET', `/projects/${p.id}/comments`)).status).toBe(404);
  });

  it('excludes deleting projects from list, archive, search, board and column listings without breaking pagination', async () => {
    const col = await column(); const tag = newId().slice(-6).toLowerCase();
    const made: any[] = [];
    for (let i = 0; i < 6; i++) { made.push(await project(col.id, { title: `Quokka${tag} ${i}` })); await new Promise((r) => setTimeout(r, 3)); }
    const arch = [made[4], made[5]];
    for (const a of arch) await call(projects, admin, 'POST', `/projects/${a.id}/archive`, {});
    // start deletion on active #1 and #2 (adjacent, so a page boundary falls on filtered rows) and archived #5
    for (const d of [made[1], made[2], made[5]]) await inA(async () => { await beginProjectDelete(await projectRepo.require(d.id)); });
    const gone = [made[1].id, made[2].id, made[5].id];
    const mine = (ids: string[]) => ids.filter((id) => made.some((m) => m.id === id));

    expect(mine((await drain('/projects', {}, admin, 1)).flat())).toEqual([made[3].id, made[0].id]);          // newest first, deleting skipped
    expect(mine((await drain('/projects', {}, admin, 2)).flat())).toEqual([made[3].id, made[0].id]);
    expect((await drain('/projects', { columnId: col.id }, admin, 1)).flat()).toEqual([made[0].id, made[3].id]);
    expect((await drain('/projects', { columnId: col.id }, admin, 2)).flat()).toEqual([made[0].id, made[3].id]);
    expect(mine((await drain('/projects/archived', {}, admin, 1)).flat())).toEqual([made[4].id]);
    const search = (await drain('/projects', { q: `quokka${tag}` }, admin, 1)).flat();
    expect(search.sort()).toEqual([made[0].id, made[3].id].sort());
    const board = (await call(projects, admin, 'GET', '/project-board', undefined, { limit: '1' })).body.columns.find((c: any) => c.id === col.id);
    expect(board.cards.map((c: any) => c.id)).toEqual([made[0].id]);
    expect(board.nextCursor).toBeTruthy();
    const rest = (await drain(`/project-columns/${col.id}/projects`, {}, admin, 1)).flat();
    expect(rest).toEqual([made[0].id, made[3].id]);
    const viaCursor = (await call(projects, admin, 'GET', `/project-columns/${col.id}/projects`, undefined, { limit: '1', cursor: board.nextCursor })).body.items.map((c: any) => c.id);
    expect(viaCursor).toEqual([made[3].id]);
    for (const id of gone) expect(rest).not.toContain(id);
    // still deletable: the retry removes them for good, and the column cannot be deleted while they are still deleting
    expect((await call(projects, admin, 'DELETE', `/project-columns/${col.id}`)).status).toBe(409);
    for (const id of gone) expect((await call(projects, admin, 'DELETE', `/projects/${id}`)).status).toBe(200);
  });

  it('does not finalise deletion when the cascade budget is exhausted, and a retry completes it', async () => {
    const p = await project((await column()).id);
    const ts = [await task(p.id), await task(p.id, { done: true }), await task(p.id), await task(p.id, { assigneeIds: [rep.user.id] }), await task(p.id, { done: true })];
    await expect(inA(async () => deleteProject(await projectRepo.require(p.id), admin.user.id, { maxPages: 2, pageSize: 1 }))).rejects.toMatchObject({ status: 409 });
    const pr = await rawProject(p.id);
    expect(pr.deleteStartedAt).toBeTruthy();
    expect(pr.deletedAt).toBeNull();                                             // not soft-deleted
    expect(pr.GSI4PK).toBeTruthy();
    const live = (await rawTasks(p.id)).filter((r) => !r.deletedAt);
    expect(live.length).toBeGreaterThan(0); expect(live.length).toBeLessThan(ts.length);
    await expectCountersMatch(p.id);                                             // counters match what is still live
    const discoverable = await inA(async () => (await Promise.all([false, true].map((d) => projectTaskRepo.query({ index: 'GSI4', pk: taskIndexPk.project(p.id, d), limit: 50 })))).flatMap((x) => x.items));
    expect(discoverable.map((t) => t.id).sort()).toEqual(live.map((r) => r.id).sort());
    expect((await call(projects, admin, 'GET', `/projects/${p.id}`)).status).toBe(404);
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);   // default budget: resumes and finishes
    expect((await rawTasks(p.id)).every((r) => r.deletedAt)).toBe(true);
    expect(await rawProject(p.id)).toMatchObject({ deletedAt: expect.any(String), taskCount: 0, doneTaskCount: 0 });
  });
});

describe('review round 4: final delete retries', () => {
  const isFinalDelete = (items: any[]) => items.some((i) => i.Put?.Item?.entityType === 'project' && i.Put.Item.type === 'deleted');
  const conflictError = () => new TransactionCanceledException({ message: 'conflict', $metadata: {}, CancellationReasons: [{ Code: 'TransactionConflict' }, { Code: 'None' }] });
  const deletedEvents = async (id: string) => (await events(id)).filter((e) => e.type === 'deleted');
  afterEach(() => { txHook.fn = null; });
  async function withTasks() {
    const p = await project((await column()).id);
    await task(p.id); await task(p.id, { done: true }); await task(p.id, { assigneeIds: [rep.user.id] });
    return p;
  }

  it('retries a transient TransactionConflict on the final transaction and writes one event', async () => {
    const p = await withTasks();
    let attempts = 0;
    txHook.fn = async (items, run) => { if (isFinalDelete(items) && ++attempts === 1) throw conflictError(); return run(); };
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);
    expect(attempts).toBe(2);
    expect(await deletedEvents(p.id)).toHaveLength(1);
    expect(await rawProject(p.id)).toMatchObject({ deletedAt: expect.any(String), taskCount: 0, doneTaskCount: 0 });
    expect((await rawTasks(p.id)).every((r) => r.deletedAt)).toBe(true);
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(404);
  });

  it('leaves the project deleting (not deleted, no event) when the final transaction fails, and a later DELETE finishes', async () => {
    const p = await withTasks();
    txHook.fn = async (items, run) => { if (isFinalDelete(items)) throw new Error('simulated DynamoDB outage'); return run(); };
    const failed = await call(projects, admin, 'DELETE', `/projects/${p.id}`);
    expect(failed.status).toBe(500);
    txHook.fn = null;
    const pr = await rawProject(p.id);
    expect(pr.deleteStartedAt).toBeTruthy(); expect(pr.deletedAt).toBeNull();
    expect(await deletedEvents(p.id)).toHaveLength(0);                                   // no premature event
    expect((await call(projects, admin, 'GET', `/projects/${p.id}`)).status).toBe(404);  // hidden while deleting
    expect((await call(projects, admin, 'POST', '/project-tasks', { projectId: p.id, subject: 'x' })).status).toBe(404);
    expect((await drain('/projects', {}, admin, 100)).flat()).not.toContain(p.id);
    await expectCountersMatch(p.id);
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);
    expect(await deletedEvents(p.id)).toHaveLength(1);
    expect(await rawProject(p.id)).toMatchObject({ deletedAt: expect.any(String), taskCount: 0, doneTaskCount: 0 });
    expect((await rawTasks(p.id)).every((r) => r.deletedAt)).toBe(true);
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(404);
    expect(await deletedEvents(p.id)).toHaveLength(1);
  });

  it('refuses to finalise from a stale copy: a project that was already completed stays untouched and gets no second event', async () => {
    const p = await withTasks();
    const stale = await inA(() => projectRepo.require(p.id));
    expect((await call(projects, admin, 'DELETE', `/projects/${p.id}`)).status).toBe(200);
    await expect(inA(() => deleteProject(stale, admin.user.id))).rejects.toMatchObject({ status: 404 });
    expect(await deletedEvents(p.id)).toHaveLength(1);
  });

  it('concurrent deletes complete once: one winner, one event, exact counters', async () => {
    for (let round = 0; round < 4; round++) {
      const p = await withTasks();
      const rs = await Promise.all([1, 2, 3].map(() => call(projects, admin, 'DELETE', `/projects/${p.id}`)));
      expect(rs.every((r) => [200, 404, 409].includes(r.status))).toBe(true);
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await deletedEvents(p.id)).toHaveLength(1);
      expect(await rawProject(p.id)).toMatchObject({ deletedAt: expect.any(String), taskCount: 0, doneTaskCount: 0 });
      expect((await rawTasks(p.id)).every((r) => r.deletedAt)).toBe(true);
      await expectCountersMatch(p.id);
    }
  });
});

describe('review round 4: task collections exclude tasks of non-live projects', () => {
  it('hides archived and deleting projects\' tasks in tenant-wide and assignee lists, with exact pagination', async () => {
    const col = await column();
    const [live1, toArchive, deleting, live2] = [await project(col.id), await project(col.id), await project(col.id), await project(col.id)];
    const u = rep.user.id;
    const win = { dueFrom: '2031-01-01', dueTo: '2031-12-31' };
    const mk = async (pr: any, day: number, extra: Record<string, unknown> = {}) =>
      (await task(pr.id, { subject: `t${day}`, dueDate: `2031-03-${String(day).padStart(2, '0')}`, assigneeIds: [u], ...extra })).id;
    // interleave live and soon-to-be-excluded rows so that excluded rows sit on every page boundary
    const ids = {
      l1a: await mk(live1, 1), x1: await mk(toArchive, 2), d1: await mk(deleting, 3), l2a: await mk(live2, 4, { priority: 'high' }),
      x2: await mk(toArchive, 5, { done: true }), l1b: await mk(live1, 6, { done: true }), d2: await mk(deleting, 7, { done: true }), l2b: await mk(live2, 8),
      x3: await mk(toArchive, 9), d3: await mk(deleting, 10), l1c: await mk(live1, 11, { priority: 'high' }), l2c: await mk(live2, 12, { done: true }),
    };
    await call(projects, admin, 'POST', `/projects/${toArchive.id}/archive`, {});
    await inA(async () => { await beginProjectDelete(await projectRepo.require(deleting.id)); });
    const open = [ids.l1a, ids.l2a, ids.l2b, ids.l1c];
    const done = [ids.l1b, ids.l2c];
    const excluded = [ids.x1, ids.x2, ids.x3, ids.d1, ids.d2, ids.d3];
    const asMe = { ...rep };
    for (const limit of [1, 2, 3, 100]) {
      for (const [q, expected] of [
        [{ status: 'open' }, open], [{ status: 'done' }, done], [{ status: 'all' }, [...open, ...done]], [{}, open],
      ] as const) {
        const wide = (await drain('/project-tasks', { ...q, ...win }, admin, limit)).flat();
        expect([limit, q, wide]).toEqual([limit, q, expected]);                       // every eligible task exactly once, in order
        const byAssignee = (await drain('/project-tasks', { ...q, ...win, assigneeId: u }, admin, limit)).flat();
        expect([limit, q, byAssignee]).toEqual([limit, q, expected]);
        const me = (await drain('/project-tasks', { ...q, ...win, assigneeId: 'me' }, asMe, limit)).flat();
        expect([limit, q, me]).toEqual([limit, q, expected]);
        for (const x of excluded) { expect(wide).not.toContain(x); expect(byAssignee).not.toContain(x); }
      }
    }
    // existing filters keep working on top of the parent check
    expect((await drain('/project-tasks', { status: 'all', priority: 'high', ...win }, admin, 1)).flat()).toEqual([ids.l2a, ids.l1c]);
    expect((await drain('/project-tasks', { status: 'all', assigneeId: u, priority: 'high', ...win }, admin, 1)).flat()).toEqual([ids.l2a, ids.l1c]);
    expect((await drain('/project-tasks', { status: 'all', dueFrom: '2031-03-05', dueTo: '2031-03-09' }, admin, 1)).flat()).toEqual([ids.l2b, ids.l1b]);
    expect((await drain('/project-tasks', { status: 'all', projectId: live2.id }, admin, 1)).flat()).toEqual([ids.l2a, ids.l2b, ids.l2c]);
    // explicit project filter keeps its status codes
    expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { projectId: toArchive.id })).status).toBe(409);
    expect((await call(projects, admin, 'GET', '/project-tasks', undefined, { projectId: deleting.id })).status).toBe(404);
    // unarchiving brings the tasks back into the collections
    await call(projects, admin, 'POST', `/projects/${toArchive.id}/unarchive`, {});
    const back = (await drain('/project-tasks', { status: 'all', ...win }, admin, 2)).flat();
    expect(back).toEqual([ids.l1a, ids.x1, ids.l2a, ids.l2b, ids.x3, ids.l1c, ids.x2, ids.l1b, ids.l2c]);
    for (const x of [ids.x1, ids.x3, ids.x2]) expect(back).toContain(x);
    for (const x of [ids.d1, ids.d2, ids.d3]) expect(back).not.toContain(x);
  });
});
