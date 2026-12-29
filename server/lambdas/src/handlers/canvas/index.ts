import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { canvasFolderRepo, canvasRepo, fileRepo, searchPk } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { diffChanges, eventItem, transact, type TxItem } from '../../shared/db/tx';
import { newId, nowIso, normalize } from '../../shared/db/util';
import { rankBetween } from '../../shared/db/rank';
import { pageLimit } from '../../shared/http/list';
import { badRequest, conflict, HttpError, notFound } from '../../shared/http/errors';
import { COUNTS_VERSION, ensureFolderCounts } from '../../shared/domain/canvas-folder-counts';
import { cleanupMarkerItem } from '../../shared/domain/canvas-cleanup';
import { Canvas, CanvasChangesInput, CanvasEdge, CanvasFolder, CanvasNode, CreateCanvasInput, CreateFolderInput, UpdateCanvasInput, UpdateFolderInput } from '../../shared/types/canvas';

/*
 * Canvas backend notes (behaviour that is easy to get wrong):
 *
 * - Ownership. Nodes and edges live in the partition `CANVAS#<canvasId>`, so a write through `/canvases/{id}/changes` can only ever
 *   touch that canvas's own items: another canvas's item with the same id is a different row. On top of that the handler rejects a
 *   payload that names another canvas (`canvasId`), an update (`version` given) of a node this canvas does not have, and edges whose
 *   endpoints are not nodes of this canvas. Deleting an id this canvas does not have is an idempotent no-op (it is NOT echoed back in
 *   deletedNodeIds/deletedEdgeIds); the web client legitimately sends deletes for items it created and removed before its first save.
 *   Known limit: ids are client-generated and there is no tenant-wide node-id index, so creating a node whose id is already used in a
 *   *different* canvas cannot be detected; it simply creates an independent row.
 *
 * - Canvas deletion is a tombstone (`deletedAt`, GSI keys removed), like every other repository in this codebase, plus a cleanup marker
 *   written in the same transaction. Nodes and edges are NOT rewritten in the request (that would be unbounded work). They stay unreachable
 *   because every read goes through `canvasRepo.require`, and every write transaction carries a live-canvas condition on the META row (see
 *   `liveGuard` / `LIVE`), so a `/changes` call racing with a delete cannot write into a deleted canvas. The scheduled job in
 *   shared/domain/canvas-cleanup.ts then purges the rows in bounded, resumable, idempotent batches.
 *
 * - Atomicity of /changes. A request is all-or-nothing: everything (live-canvas guard, upserts, deletes including cascaded edges, viewport and
 *   the CrmEvent) is ONE DynamoDB transaction, limited to 100 items. A request that does not fit is rejected with 400 before anything is written.
 *   Consequence: deleting a node whose cascade would need more edge deletions than fit must be done by deleting edges first, in smaller requests.
 *
 * - Referential integrity under concurrency. Pre-transaction reads (folder/target exists) are only fast paths. Canvas and folder membership is
 *   tracked with counters on the folder row, updated in the same transaction as the member (see `folderCount` and
 *   shared/domain/canvas-folder-counts.ts for the legacy-folder initialisation and the fail-closed delete). Node references to files, folders
 *   and canvases are re-checked with ConditionChecks inside the graph transaction (see `checkReferences`), counted in the 100-item budget.
 *   Assumption: counters are initialised only after the counter-aware code is fully deployed (no old-code request still in flight).
 *
 * - Folder moves. A move writes the folder with a condition on its previous parent and adds ConditionChecks that every ancestor of the new
 *   parent still has the parent pointer that was validated, so two concurrent moves cannot both pass validation and create a cycle.
 *
 * - Events. The plan says every change writes a CrmEvent. Canvas/folder lifecycle changes write one event each (entity `canvas` /
 *   `canvas_folder`, same `ENT#<entityType>#<id>` layout and event types as projects). Graph edits arrive as debounced autosaves, so a
 *   request writes ONE summarising `updated` event on the canvas with counts only (no node content, urls or file ids) instead of one
 *   event per node/edge, which would flood the events table and the aggregator stream. Viewport-only saves write no event.
 */

const router = createRouter();

/** A canvas that is not soft-deleted. Same shape as PROJECT_LIVE in the projects domain. */
const TX_MAX = 100;
/** Condition text for "this record exists and is not soft-deleted"; used for guards on folders, files and canvases. */
const LIVE_TARGET = 'attribute_exists(pk) AND (attribute_not_exists(deletedAt) OR deletedAt = :null)';
const liveCheck = (TableName: string, Key: { PK: string; SK: string }): TxItem => ({ ConditionCheck: { TableName, Key, ConditionExpression: LIVE_TARGET, ExpressionAttributeValues: { ':null': null } } });
/** Adds an AND-ed condition to an Update item built by a repository. */
function withCondition(item: TxItem, expr: string, values: Record<string, unknown>): TxItem {
  const u = item.Update!;
  return { Update: { ...u, ConditionExpression: `(${u.ConditionExpression}) AND ${expr}`, ExpressionAttributeValues: { ...(u.ExpressionAttributeValues ?? {}), ...values } } };
}
/*
 * Folder membership counters (full description in shared/domain/canvas-folder-counts.ts). `canvasCount` = canvases (active and archived) in the
 * folder, `childCount` = live child folders, `countsV` = counters are initialised. Every create / move / delete of a canvas or folder adjusts the
 * affected counters in the SAME transaction; increments require the folder to be live, decrements require the counter to be >= 1, and all of
 * them require `countsV`. Folder deletion requires both counters to be exactly 0, so it fails closed for uninitialised folders.
 * Because every one of these operations writes the folder row, DynamoDB serialises them: exactly one of "operation" and "folder delete" wins.
 */
type Counter = 'canvasCount' | 'childCount';
const folderCount = (folderId: string, field: Counter, delta: 1 | -1, o: { live?: boolean; extra?: { expr: string; values: Record<string, unknown> } } = {}): TxItem => ({
  Update: {
    TableName: tables.canvases, Key: canvasFolderRepo.metaKey(folderId), UpdateExpression: `ADD ${field} :d`,
    ConditionExpression: ['attribute_exists(pk)', 'countsV = :cv', ...(delta < 0 ? [`${field} >= :one`] : []), ...(o.live ? ['(attribute_not_exists(deletedAt) OR deletedAt = :null)'] : []), ...(o.extra ? [o.extra.expr] : [])].join(' AND '),
    ExpressionAttributeValues: { ':d': delta, ':cv': COUNTS_VERSION, ...(delta < 0 ? { ':one': 1 } : {}), ...(o.live ? { ':null': null } : {}), ...(o.extra?.values ?? {}) },
  },
});
/** A new folder starts with exact (zero) counters. */
const newFolderPut = (folder: CanvasFolder): TxItem => { const put = canvasFolderRepo.buildPut(folder); return { Put: { ...put.Put!, Item: { ...put.Put!.Item, canvasCount: 0, childCount: 0, countsV: COUNTS_VERSION } } }; };
const LIVE = { expr: '(attribute_not_exists(deletedAt) OR deletedAt = :live)', values: { ':live': null } as Record<string, unknown> };
const liveGuard = (canvasId: string): TxItem => ({
  ConditionCheck: {
    TableName: tables.canvases, Key: { PK: `CANVAS#${canvasId}`, SK: 'META' },
    ConditionExpression: `attribute_exists(pk) AND ${LIVE.expr}`, ExpressionAttributeValues: { ...LIVE.values },
  },
});


// ---- Folders --------------------------------------------------------------------------------------------------------
router.get('/canvas-folders', withAuth('canvas:read', NoBody, async () => ({ items: (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).sort((a, b) => a.rank.localeCompare(b.rank)) })));
router.post('/canvas-folders', withAuth('canvas:write', CreateFolderInput, async (req, body) => {
  if (body.parentId) { await canvasFolderRepo.require(body.parentId, 'folder'); await ensureFolderCounts([body.parentId]); }
  const siblings = (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).filter((f) => f.parentId === body.parentId);
  const now = nowIso();
  const folder = CanvasFolder.parse({ id: newId(), parentId: body.parentId, name: body.name, rank: rankBetween(siblings.map((f) => f.rank).sort().at(-1) ?? null, null), createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null });
  await transact([
    ...(folder.parentId ? [folderCount(folder.parentId, 'childCount', 1, { live: true })] : []), newFolderPut(folder),
    eventItem({ entityType: 'canvas_folder', entityId: folder.id, actorId: req.ctx.userId, type: 'created', meta: { name: folder.name } }),
  ], (i) => (folder.parentId && i === 0 ? notFound('folder') : undefined));
  return folder;
}, { status: 201 }));
router.patch('/canvas-folders/{id}', withAuth('canvas:write', UpdateFolderInput, async (req, body) => {
  const folder = await canvasFolderRepo.require(req.params.id!, 'folder');
  // `parentId: null` moves to the root, an absent `parentId` leaves the parent alone.
  const parentChanged = body.parentId !== undefined && body.parentId !== folder.parentId;
  const chain = new Map<string, string | null>(); // ancestors of the new parent (new parent first) -> the parentId that was validated
  if (body.parentId) {
    if (body.parentId === folder.id) throw badRequest('A folder cannot contain itself');
    const byId = new Map((await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).map((f) => [f.id, f]));
    if (!byId.has(body.parentId)) throw notFound('folder');
    const seen = new Set<string>();
    for (let cur: string | null | undefined = body.parentId; cur && !seen.has(cur); cur = byId.get(cur)?.parentId) {
      if (cur === folder.id) throw badRequest('A folder cannot be moved beneath one of its own subfolders');
      seen.add(cur);
      const f = byId.get(cur);
      if (!f) throw notFound('folder');
      chain.set(cur, f.parentId);
    }
  }
  if (parentChanged) await ensureFolderCounts([folder.parentId, body.parentId]);
  const LIVE_F = '(attribute_not_exists(deletedAt) OR deletedAt = :null)';
  const pin = (id: string, name: string) => (chain.has(id) ? { expr: `parentId = :${name}`, values: { [`:${name}`]: chain.get(id) } } : undefined);
  const counters: TxItem[] = [];
  if (parentChanged) {
    // The ancestor chain (new parent upwards) must still look like this at commit time; the new parent's pin rides on its counter update.
    if (body.parentId) { counters.push(folderCount(body.parentId, 'childCount', 1, { live: true, extra: pin(body.parentId, 'newPp') })); chain.delete(body.parentId); }
    if (folder.parentId) { const old = folder.parentId; counters.push(folderCount(old, 'childCount', -1, { extra: pin(old, 'oldPp') })); chain.delete(old); }
  }
  const guards: TxItem[] = [...chain].map(([id, parent]) => ({ ConditionCheck: { TableName: tables.canvases, Key: canvasFolderRepo.metaKey(id), ConditionExpression: `attribute_exists(pk) AND ${LIVE_F} AND parentId = :parent`, ExpressionAttributeValues: { ':null': null, ':parent': parent } } }));
  const { item, next } = canvasFolderRepo.buildUpdate(folder, body, { condition: { expr: `${LIVE_F}${body.parentId !== undefined ? ' AND parentId = :oldParent' : ''}`, values: { ':null': null, ...(body.parentId !== undefined ? { ':oldParent': folder.parentId } : {}) } } });
  const changes = diffChanges(folder, next, ['name', 'parentId']);
  const events = changes.length ? [eventItem({ entityType: 'canvas_folder', entityId: folder.id, actorId: req.ctx.userId, type: changes.some((c) => c.field === 'parentId') ? 'moved' : 'updated', changes })] : [];
  const txItems = [item, ...counters, ...guards, ...events];
  if (txItems.length > TX_MAX) throw badRequest('Folders are nested too deeply to move into');
  await transact(txItems, () => conflict('The folder tree changed while moving this folder, reload and retry'));
  return next;
}));
router.delete('/canvas-folders/{id}', withAuth('canvas:delete', NoBody, async (req) => {
  const folder = await canvasFolderRepo.require(req.params.id!, 'folder');
  const kids = (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).some((f) => f.parentId === folder.id);
  const canvases = await canvasRepo.query({ index: 'GSI4', pk: `CANVAS#FOLDER#${folder.id}`, limit: 1 });
  // Archived canvases live in their own index partition and would otherwise be orphaned by the folder delete.
  const archived = canvases.items.length ? canvases : await canvasRepo.query({ index: 'GSI4', pk: 'CANVAS#FOLDER#archived', limit: 1, filter: (c) => c.folderId === folder.id });
  if (kids || archived.items.length) throw conflict('Move or delete what is inside this folder first');
  // The reads above are only a fast path; the transaction re-checks liveness and the membership counter atomically.
  await ensureFolderCounts([folder.id, folder.parentId]); // legacy folders get exact counters first (consistent reads); an inexact count can not reach the condition below
  await transact([
    withCondition(canvasFolderRepo.buildSoftDelete(folder), '(attribute_not_exists(deletedAt) OR deletedAt = :null) AND countsV = :cv AND canvasCount = :zero AND childCount = :zero AND parentId = :pp', { ':null': null, ':cv': COUNTS_VERSION, ':zero': 0, ':pp': folder.parentId }),
    ...(folder.parentId ? [folderCount(folder.parentId, 'childCount', -1)] : []),
    eventItem({ entityType: 'canvas_folder', entityId: folder.id, actorId: req.ctx.userId, type: 'deleted', meta: { name: folder.name } }),
  ], () => conflict('Move or delete what is inside this folder first'));
  return { ok: true };
}));

// ---- Canvases -------------------------------------------------------------------------------------------------------
/*
 * Filters combine with AND:
 *   archived  'true' = only archived canvases, absent/'false' = only active ones.
 *   folderId  without q: the folder's canvases (absent = root folder). With q: restricts the search to that folder, absent = every folder.
 *   q         (>= 2 chars) title-prefix search; shorter text is ignored as before.
 *   tag       must be one of the canvas tags.
 */
router.get('/canvases', withAuth('canvas:read', NoBody, async (req) => {
  const flag = req.query.archived;
  if (flag !== undefined && flag !== 'true' && flag !== 'false') throw badRequest('archived must be "true" or "false"');
  const archived = flag === 'true';
  const folderId = req.query.folderId || undefined;
  const tag = req.query.tag;
  const q = req.query.q?.trim();
  const filter = (c: Canvas) => c.isArchived === archived && (!folderId || c.folderId === folderId) && (!tag || c.tags.includes(tag));
  const limit = pageLimit(req.query);
  if (q && q.length >= 2) return canvasRepo.query({ index: 'GSI5', pk: searchPk('CANVAS', q), skBegins: normalize(q), limit, cursor: req.query.cursor, filter, forward: true });
  const partition = archived ? 'archived' : (folderId ?? 'root');
  return canvasRepo.query({ index: 'GSI4', pk: `CANVAS#FOLDER#${partition}`, limit, cursor: req.query.cursor, filter, forward: true });
}));
router.post('/canvases', withAuth('canvas:write', CreateCanvasInput, async (req, body) => {
  if (body.folderId) await canvasFolderRepo.require(body.folderId, 'folder');
  const now = nowIso();
  const canvas = Canvas.parse({ id: newId(), folderId: body.folderId, title: body.title, tags: body.tags, isArchived: false, viewport: { x: 0, y: 0, zoom: 1 }, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null });
  await ensureFolderCounts([canvas.folderId]);
  await transact([
    ...(canvas.folderId ? [folderCount(canvas.folderId, 'canvasCount', 1, { live: true })] : []), canvasRepo.buildPut(canvas),
    eventItem({ entityType: 'canvas', entityId: canvas.id, actorId: req.ctx.userId, type: 'created', meta: { title: canvas.title } }),
  ], (i) => (canvas.folderId && i === 0 ? notFound('folder') : undefined));
  return canvas;
}, { status: 201 }));

async function loadCanvas(id: string) {
  const canvas = await canvasRepo.require(id, 'canvas');
  const nodes: CanvasNode[] = []; const edges: CanvasEdge[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(new QueryCommand({ TableName: tables.canvases, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `CANVAS#${id}` }, ExclusiveStartKey: start }));
    for (const i of res.Items ?? []) { const sk = String(i.GSI6SK); if (sk.startsWith('NODE#')) nodes.push(CanvasNode.parse(i)); else if (sk.startsWith('EDGE#')) edges.push(CanvasEdge.parse(i)); }
    start = res.LastEvaluatedKey;
  } while (start);
  return { canvas, nodes, edges };
}
// One query on the canvas partition; the META row is checked first, so a deleted canvas is a 404 and its nodes/edges are never returned.
router.get('/canvases/{id}', withAuth('canvas:read', NoBody, (req) => loadCanvas(req.params.id!)));
router.patch('/canvases/{id}', withAuth('canvas:write', UpdateCanvasInput, async (req, body) => {
  const existing = await canvasRepo.require(req.params.id!, 'canvas');
  const folderId = body.folderId !== undefined ? body.folderId : (body.isArchived === false ? existing.folderId : null);
  if (folderId) await canvasFolderRepo.require(folderId, 'folder');
  // `folderId = :ofid` pins the folder whose counter this transaction adjusts: a concurrent move of the same canvas makes this one fail instead of corrupting the counts.
  const { item, next } = canvasRepo.buildUpdate(existing, body, { condition: { expr: `${LIVE.expr} AND folderId = :ofid`, values: { ...LIVE.values, ':ofid': existing.folderId } } });
  const changes = diffChanges(existing, next, ['title', 'folderId', 'tags']);
  const events: TxItem[] = [];
  if (changes.length) events.push(eventItem({ entityType: 'canvas', entityId: existing.id, actorId: req.ctx.userId, type: changes.length === 1 && changes[0]!.field === 'folderId' ? 'moved' : 'updated', changes }));
  if (existing.isArchived !== next.isArchived) events.push(eventItem({ entityType: 'canvas', entityId: existing.id, actorId: req.ctx.userId, type: next.isArchived ? 'archived' : 'unarchived', changes: [{ field: 'isArchived', from: existing.isArchived, to: next.isArchived }], meta: { title: next.title } }));
  if (existing.folderId !== next.folderId) await ensureFolderCounts([existing.folderId, next.folderId]);
  const items: TxItem[] = [item];
  let newFolderIdx = -1;
  if (existing.folderId !== next.folderId) {
    if (existing.folderId) items.push(folderCount(existing.folderId, 'canvasCount', -1));
    if (next.folderId) { newFolderIdx = items.length; items.push(folderCount(next.folderId, 'canvasCount', 1, { live: true })); }
  }
  await transact([...items, ...events], (i) => (i === newFolderIdx ? notFound('folder') : undefined));
  return next;
}));
router.delete('/canvases/{id}', withAuth('canvas:delete', NoBody, async (req) => {
  const canvas = await canvasRepo.require(req.params.id!, 'canvas');
  await ensureFolderCounts([canvas.folderId]);
  await transact([
    withCondition(canvasRepo.buildSoftDelete(canvas), `${LIVE.expr} AND folderId = :ofid`, { ...LIVE.values, ':ofid': canvas.folderId }),
    ...(canvas.folderId ? [folderCount(canvas.folderId, 'canvasCount', -1)] : []), cleanupMarkerItem(canvas.id), eventItem({ entityType: 'canvas', entityId: canvas.id, actorId: req.ctx.userId, type: 'deleted', meta: { title: canvas.title } })]);
  return { ok: true };
}));

// ---- Graph changes --------------------------------------------------------------------------------------------------
const nodeItem = (n: CanvasNode, prevVersion: number | null): TxItem => ({
  Put: {
    TableName: tables.canvases, Item: { ...n, PK: `CANVAS#${n.canvasId}`, SK: `NODE#${n.id}`, entityType: 'CanvasNode', schemaVersion: 1 },
    ...(prevVersion === null ? { ConditionExpression: 'attribute_not_exists(pk)' } : { ConditionExpression: '#v = :v', ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':v': prevVersion } }),
  },
});

const refOf = (n: CanvasNode): [kind: 'file' | 'folder' | 'canvas', id: string] | null =>
  n.type === 'file' ? ['file', n.fileId] : n.type === 'folder' ? ['folder', n.targetFolderId] : n.type === 'canvas' ? ['canvas', n.targetCanvasId] : null;

interface RefCheck { what: 'file' | 'folder' | 'canvas'; item: TxItem }
/**
 * Node references must point at live records of this tenant. Unchanged references are not re-checked, so moving a node whose target was deleted
 * later still saves. Returns one ConditionCheck per distinct new/changed target; they go into the graph transaction, so a target deleted between
 * this read and the commit fails the whole save (404) instead of leaving a dangling reference. Files, folders and canvases are all soft-deleted by
 * a write to their META row, which serialises against the check.
 */
async function checkReferences(nodes: CanvasNode[], before: Map<string, CanvasNode>): Promise<RefCheck[]> {
  const need = { file: new Set<string>(), folder: new Set<string>(), canvas: new Set<string>() };
  for (const n of nodes) {
    const ref = refOf(n);
    if (!ref) continue;
    const prev = before.get(n.id); const prevRef = prev ? refOf(prev) : null;
    if (prevRef && prevRef[0] === ref[0] && prevRef[1] === ref[1]) continue;
    need[ref[0]].add(ref[1]);
  }
  await Promise.all([
    ...[...need.file].map((id) => fileRepo.require(id, 'file')),
    ...[...need.folder].map((id) => canvasFolderRepo.require(id, 'folder')),
    ...[...need.canvas].map((id) => canvasRepo.require(id, 'canvas')),
  ]);
  return [
    ...[...need.file].map((id): RefCheck => ({ what: 'file', item: liveCheck(tables.files, fileRepo.metaKey(id)) })),
    ...[...need.folder].map((id): RefCheck => ({ what: 'folder', item: liveCheck(tables.canvases, canvasFolderRepo.metaKey(id)) })),
    ...[...need.canvas].map((id): RefCheck => ({ what: 'canvas', item: liveCheck(tables.canvases, canvasRepo.metaKey(id)) })),
  ];
}

const parseOr400 = <T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: unknown[] } } }, value: unknown, what: string): T => {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError('invalid_body', `${what} failed validation`, r.error.issues);
  return r.data;
};
const assertOwnCanvas = (value: { canvasId?: unknown }, canvasId: string, what: string) => {
  if (value.canvasId !== undefined && value.canvasId !== canvasId) throw badRequest(`${what} belongs to a different canvas`);
};

router.post('/canvases/{id}/changes', withAuth('canvas:write', CanvasChangesInput, async (req, body) => {
  const { canvas, nodes: existingNodes, edges: existingEdges } = await loadCanvas(req.params.id!);
  const nodeById = new Map(existingNodes.map((n) => [n.id, n]));
  const edgeById = new Map(existingEdges.map((e) => [e.id, e]));
  const originalNodes = new Map(nodeById);

  // Shape of the request itself: a transaction cannot touch one row twice.
  const dup = (ids: string[]) => ids.length !== new Set(ids).size;
  if (dup(body.upsertNodes.map((u) => u.id)) || dup(body.upsertEdges.map((u) => u.id))) throw badRequest('The same node or edge appears more than once in upserts');
  const upsertNodeIds = new Set(body.upsertNodes.map((u) => u.id));
  const upsertEdgeIds = new Set(body.upsertEdges.map((u) => u.id));
  if (body.deleteNodeIds.some((id) => upsertNodeIds.has(id)) || body.deleteEdgeIds.some((id) => upsertEdgeIds.has(id))) throw badRequest('A node or edge cannot be upserted and deleted in the same request');

  for (const u of body.upsertNodes) {
    assertOwnCanvas(u as { canvasId?: unknown }, canvas.id, `Node ${u.id}`);
    // `version` marks an update of a loaded node; without it the node is created.
    if (u.version !== undefined && !nodeById.has(u.id)) throw notFound('node');
  }
  const stale = body.upsertNodes.filter((u) => { const cur = nodeById.get(u.id); return cur && u.version !== undefined && u.version !== cur.version; }).map((u) => u.id);
  if (stale.length) throw new HttpError('conflict', 'Some nodes changed since you loaded them', { staleNodeIds: stale, current: stale.map((id) => nodeById.get(id)) });

  const nodePuts: TxItem[] = [];
  const savedNodes: CanvasNode[] = [];
  for (const u of body.upsertNodes) {
    const cur = nodeById.get(u.id);
    const merged = parseOr400(CanvasNode, { width: 240, height: 120, zIndex: 0, color: null, ...(cur ?? {}), ...u, canvasId: canvas.id, version: (cur?.version ?? -1) + 1 }, `Node ${u.id}`);
    savedNodes.push(merged); nodeById.set(merged.id, merged);
    nodePuts.push(nodeItem(merged, cur ? cur.version : null));
  }
  const refChecks = await checkReferences(savedNodes, originalNodes);

  // Only ids that exist in THIS canvas are deleted (and echoed back); anything else is ignored.
  const deletedNodes = new Set(body.deleteNodeIds.filter((id) => originalNodes.has(id)));
  for (const id of deletedNodes) nodeById.delete(id);
  const deletedEdges = new Set(body.deleteEdgeIds.filter((id) => edgeById.has(id)));
  for (const e of existingEdges) if (deletedNodes.has(e.fromNodeId) || deletedNodes.has(e.toNodeId)) deletedEdges.add(e.id);

  const savedEdges: CanvasEdge[] = [];
  const edgePuts: TxItem[] = [];
  for (const u of body.upsertEdges) {
    assertOwnCanvas(u as { canvasId?: unknown }, canvas.id, `Edge ${u.id}`);
    const merged = parseOr400(CanvasEdge, { label: null, fromSide: null, toSide: null, ...(edgeById.get(u.id) ?? {}), ...u, canvasId: canvas.id }, `Edge ${u.id}`);
    // nodeById only holds this canvas's nodes (minus the ones deleted above), so foreign node ids land here too.
    if (!nodeById.has(merged.fromNodeId) || !nodeById.has(merged.toNodeId)) throw badRequest(`Edge ${merged.id} points at a node that does not exist`);
    deletedEdges.delete(merged.id);
    savedEdges.push(merged);
    edgePuts.push({ Put: { TableName: tables.canvases, Item: { ...merged, PK: `CANVAS#${canvas.id}`, SK: `EDGE#${merged.id}`, entityType: 'CanvasEdge', schemaVersion: 1 } } });
  }
  const edgeDeletes: TxItem[] = [...deletedEdges].map((id) => ({ Delete: { TableName: tables.canvases, Key: { PK: `CANVAS#${canvas.id}`, SK: `EDGE#${id}` } } }));
  const nodeDeletes: TxItem[] = [...deletedNodes].map((id) => ({ Delete: { TableName: tables.canvases, Key: { PK: `CANVAS#${canvas.id}`, SK: `NODE#${id}` } } }));

  const graphChanged = nodePuts.length + edgePuts.length + edgeDeletes.length + nodeDeletes.length > 0;
  // Item 0 of the transaction is the live-canvas guard (the viewport update carries the same condition itself, a row cannot be written twice).
  const head: TxItem = body.viewport ? canvasRepo.buildUpdate(canvas, { viewport: body.viewport }, { condition: LIVE }).item : liveGuard(canvas.id);
  const total = 1 + refChecks.length + nodePuts.length + edgePuts.length + edgeDeletes.length + nodeDeletes.length + (graphChanged ? 1 : 0);
  if (total > TX_MAX) {
    const cascaded = edgeDeletes.length - body.deleteEdgeIds.filter((id) => edgeById.has(id)).length;
    throw badRequest(`Too many changes for one atomic save (${total} writes, the limit is ${TX_MAX} including the guard, the event and one check per new node reference target). Send smaller batches${cascaded > 0 ? '; deleting these nodes also deletes ' + cascaded + ' attached edges, delete some of those edges in a separate request first' : ''}`);
  }
  if (!graphChanged && !body.viewport) return { nodes: savedNodes, edges: savedEdges, deletedNodeIds: [], deletedEdgeIds: [] };
  const event = graphChanged ? [eventItem({
    entityType: 'canvas', entityId: canvas.id, actorId: req.ctx.userId, type: 'updated',
    meta: { nodesUpserted: nodePuts.length, nodesDeleted: nodeDeletes.length, edgesUpserted: edgePuts.length, edgesDeleted: edgeDeletes.length },
  })] : [];
  await transact([head, ...refChecks.map((r) => r.item), ...nodePuts, ...edgePuts, ...edgeDeletes, ...nodeDeletes, ...event], (i) => (i === 0 ? notFound('canvas') : refChecks[i - 1] ? notFound(refChecks[i - 1]!.what) : undefined));
  return { nodes: savedNodes, edges: savedEdges, deletedNodeIds: [...deletedNodes], deletedEdgeIds: [...deletedEdges] };
}));

export const handler = router.handle;
