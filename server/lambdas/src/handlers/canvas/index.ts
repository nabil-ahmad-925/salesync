import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { canvasFolderRepo, canvasRepo, fileRepo, searchPk } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { diffChanges, eventItem, transact, type TxItem } from '../../shared/db/tx';
import { newId, nowIso, normalize, searchPrefix } from '../../shared/db/util';
import { rankBetween } from '../../shared/db/rank';
import { pageLimit } from '../../shared/http/list';
import { badRequest, conflict, HttpError, notFound } from '../../shared/http/errors';
import { COUNTS_VERSION, ensureFolderCounts } from '../../shared/domain/canvas-folder-counts';
import { cleanupMarkerItem } from '../../shared/domain/canvas-cleanup';
import { Canvas, CanvasChangesInput, CanvasEdge, CanvasFolder, CanvasNode, CanvasNodeFieldsInput, CreateCanvasInput, CreateFolderInput, UpdateCanvasInput, UpdateFolderInput } from '../../shared/types/canvas';





































const router = createRouter();


const TX_MAX = 100;

// An absurdly long id would exceed DynamoDB's key limit (a 500); no real record has one.
const MAX_ID_LENGTH = 64;
const idParam = (req: { params: Record<string, string | undefined> }, what: string): string => {
  const id = req.params.id!;
  if (id.length > MAX_ID_LENGTH) throw notFound(what);
  return id;
};

const LIVE_TARGET = 'attribute_exists(pk) AND (attribute_not_exists(deletedAt) OR deletedAt = :null)';
const liveCheck = (TableName: string, Key: { PK: string; SK: string }): TxItem => ({ ConditionCheck: { TableName, Key, ConditionExpression: LIVE_TARGET, ExpressionAttributeValues: { ':null': null } } });

function withCondition(item: TxItem, expr: string, values: Record<string, unknown>): TxItem {
  const u = item.Update!;
  return { Update: { ...u, ConditionExpression: `(${u.ConditionExpression}) AND ${expr}`, ExpressionAttributeValues: { ...(u.ExpressionAttributeValues ?? {}), ...values } } };
}







type Counter = 'canvasCount' | 'childCount';
const folderCount = (folderId: string, field: Counter, delta: 1 | -1, o: { live?: boolean; extra?: { expr: string; values: Record<string, unknown> } } = {}): TxItem => ({
  Update: {
    TableName: tables.canvases, Key: canvasFolderRepo.metaKey(folderId), UpdateExpression: `ADD ${field} :d`,
    ConditionExpression: ['attribute_exists(pk)', 'countsV = :cv', ...(delta < 0 ? [`${field} >= :one`] : []), ...(o.live ? ['(attribute_not_exists(deletedAt) OR deletedAt = :null)'] : []), ...(o.extra ? [o.extra.expr] : [])].join(' AND '),
    ExpressionAttributeValues: { ':d': delta, ':cv': COUNTS_VERSION, ...(delta < 0 ? { ':one': 1 } : {}), ...(o.live ? { ':null': null } : {}), ...(o.extra?.values ?? {}) },
  },
});

const newFolderPut = (folder: CanvasFolder): TxItem => { const put = canvasFolderRepo.buildPut(folder); return { Put: { ...put.Put!, Item: { ...put.Put!.Item, canvasCount: 0, childCount: 0, countsV: COUNTS_VERSION } } }; };
const LIVE = { expr: '(attribute_not_exists(deletedAt) OR deletedAt = :live)', values: { ':live': null } as Record<string, unknown> };
const liveGuard = (canvasId: string): TxItem => ({
  ConditionCheck: {
    TableName: tables.canvases, Key: { PK: `CANVAS#${canvasId}`, SK: 'META' },
    ConditionExpression: `attribute_exists(pk) AND ${LIVE.expr}`, ExpressionAttributeValues: { ...LIVE.values },
  },
});



router.get('/canvas-folders', withAuth('canvas:read', NoBody, async () => ({ items: (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).sort((a, b) => a.rank.localeCompare(b.rank)) })));
router.post('/canvas-folders', withAuth('canvas:create', CreateFolderInput, async (req, body) => {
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
router.patch('/canvas-folders/{id}', withAuth('canvas:update', UpdateFolderInput, async (req, body) => {
  const folder = await canvasFolderRepo.require(idParam(req, 'folder'), 'folder');

  const parentChanged = body.parentId !== undefined && body.parentId !== folder.parentId;
  const chain = new Map<string, string | null>();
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
  const folder = await canvasFolderRepo.require(idParam(req, 'folder'), 'folder');
  const kids = (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).some((f) => f.parentId === folder.id);
  const canvases = await canvasRepo.query({ index: 'GSI4', pk: `CANVAS#FOLDER#${folder.id}`, limit: 1 });

  const archived = canvases.items.length ? canvases : await canvasRepo.query({ index: 'GSI4', pk: 'CANVAS#FOLDER#archived', limit: 1, filter: (c) => c.folderId === folder.id });
  if (kids || archived.items.length) throw conflict('Move or delete what is inside this folder first');

  await ensureFolderCounts([folder.id, folder.parentId]);
  await transact([
    withCondition(canvasFolderRepo.buildSoftDelete(folder), '(attribute_not_exists(deletedAt) OR deletedAt = :null) AND countsV = :cv AND canvasCount = :zero AND childCount = :zero AND parentId = :pp', { ':null': null, ':cv': COUNTS_VERSION, ':zero': 0, ':pp': folder.parentId }),
    ...(folder.parentId ? [folderCount(folder.parentId, 'childCount', -1)] : []),
    eventItem({ entityType: 'canvas_folder', entityId: folder.id, actorId: req.ctx.userId, type: 'deleted', meta: { name: folder.name } }),
  ], () => conflict('Move or delete what is inside this folder first'));
  return { ok: true };
}));









router.get('/canvases', withAuth('canvas:read', NoBody, async (req) => {
  const flag = req.query.archived;
  if (flag !== undefined && flag !== 'true' && flag !== 'false') throw badRequest('archived must be "true" or "false"');
  const archived = flag === 'true';
  const folderId = req.query.folderId || undefined;
  const tag = req.query.tag;
  const q = req.query.q?.trim();
  if (folderId && folderId.length > MAX_ID_LENGTH) return { items: [] };
  const filter = (c: Canvas) => c.isArchived === archived && (!folderId || c.folderId === folderId) && (!tag || c.tags.includes(tag));
  const limit = pageLimit(req.query);
  if (q && q.length >= 2) return canvasRepo.query({ index: 'GSI5', pk: searchPk('CANVAS', q), skBegins: searchPrefix(q), limit, cursor: req.query.cursor, filter, forward: true });
  const partition = archived ? 'archived' : (folderId ?? 'root');
  return canvasRepo.query({ index: 'GSI4', pk: `CANVAS#FOLDER#${partition}`, limit, cursor: req.query.cursor, filter, forward: true });
}));
router.post('/canvases', withAuth('canvas:create', CreateCanvasInput, async (req, body) => {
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

router.get('/canvases/{id}', withAuth('canvas:read', NoBody, (req) => loadCanvas(idParam(req, 'canvas'))));
router.patch('/canvases/{id}', withAuth('canvas:update', UpdateCanvasInput, async (req, body) => {
  const existing = await canvasRepo.require(idParam(req, 'canvas'), 'canvas');
  const folderId = body.folderId !== undefined ? body.folderId : (body.isArchived === false ? existing.folderId : null);
  if (folderId) await canvasFolderRepo.require(folderId, 'folder');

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
  const canvas = await canvasRepo.require(idParam(req, 'canvas'), 'canvas');
  await ensureFolderCounts([canvas.folderId]);
  await transact([
    withCondition(canvasRepo.buildSoftDelete(canvas), `${LIVE.expr} AND folderId = :ofid`, { ...LIVE.values, ':ofid': canvas.folderId }),
    ...(canvas.folderId ? [folderCount(canvas.folderId, 'canvasCount', -1)] : []), cleanupMarkerItem(canvas.id), eventItem({ entityType: 'canvas', entityId: canvas.id, actorId: req.ctx.userId, type: 'deleted', meta: { title: canvas.title } })]);
  return { ok: true };
}));


const nodeItem = (n: CanvasNode, prevVersion: number | null): TxItem => ({
  Put: {
    TableName: tables.canvases, Item: { ...n, PK: `CANVAS#${n.canvasId}`, SK: `NODE#${n.id}`, entityType: 'CanvasNode', schemaVersion: 1 },
    ...(prevVersion === null ? { ConditionExpression: 'attribute_not_exists(pk)' } : { ConditionExpression: '#v = :v', ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':v': prevVersion } }),
  },
});

const refOf = (n: CanvasNode): [kind: 'file' | 'folder' | 'canvas', id: string] | null =>
  n.type === 'file' ? ['file', n.fileId] : n.type === 'folder' ? ['folder', n.targetFolderId] : n.type === 'canvas' ? ['canvas', n.targetCanvasId] : null;

interface RefCheck { what: 'file' | 'folder' | 'canvas'; item: TxItem }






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

router.post('/canvases/{id}/changes', withAuth('canvas:update', CanvasChangesInput, async (req, body) => {
  const { canvas, nodes: existingNodes, edges: existingEdges } = await loadCanvas(idParam(req, 'canvas'));
  const nodeById = new Map(existingNodes.map((n) => [n.id, n]));
  const edgeById = new Map(existingEdges.map((e) => [e.id, e]));
  const originalNodes = new Map(nodeById);


  const dup = (ids: string[]) => ids.length !== new Set(ids).size;
  if (dup(body.upsertNodes.map((u) => u.id)) || dup(body.upsertEdges.map((u) => u.id))) throw badRequest('The same node or edge appears more than once in upserts');
  const upsertNodeIds = new Set(body.upsertNodes.map((u) => u.id));
  const upsertEdgeIds = new Set(body.upsertEdges.map((u) => u.id));
  if (body.deleteNodeIds.some((id) => upsertNodeIds.has(id)) || body.deleteEdgeIds.some((id) => upsertEdgeIds.has(id))) throw badRequest('A node or edge cannot be upserted and deleted in the same request');

  for (const u of body.upsertNodes) {
    assertOwnCanvas(u as { canvasId?: unknown }, canvas.id, `Node ${u.id}`);

    if (u.version !== undefined && !nodeById.has(u.id)) throw notFound('node');
  }
  const stale = body.upsertNodes.filter((u) => { const cur = nodeById.get(u.id); return cur && u.version !== undefined && u.version !== cur.version; }).map((u) => u.id);
  if (stale.length) throw new HttpError('conflict', 'Some nodes changed since you loaded them', { staleNodeIds: stale, current: stale.map((id) => nodeById.get(id)) });

  const nodePuts: TxItem[] = [];
  const savedNodes: CanvasNode[] = [];
  for (const u of body.upsertNodes) {
    const cur = nodeById.get(u.id);
    parseOr400(CanvasNodeFieldsInput, u, `Node ${u.id}`);
    const merged = parseOr400(CanvasNode, { width: 240, height: 120, zIndex: 0, color: null, ...(cur ?? {}), ...u, canvasId: canvas.id, version: (cur?.version ?? -1) + 1 }, `Node ${u.id}`);
    savedNodes.push(merged); nodeById.set(merged.id, merged);
    nodePuts.push(nodeItem(merged, cur ? cur.version : null));
  }
  const refChecks = await checkReferences(savedNodes, originalNodes);


  const deletedNodes = new Set(body.deleteNodeIds.filter((id) => originalNodes.has(id)));
  for (const id of deletedNodes) nodeById.delete(id);
  const deletedEdges = new Set(body.deleteEdgeIds.filter((id) => edgeById.has(id)));
  for (const e of existingEdges) if (deletedNodes.has(e.fromNodeId) || deletedNodes.has(e.toNodeId)) deletedEdges.add(e.id);

  const savedEdges: CanvasEdge[] = [];
  const edgePuts: TxItem[] = [];
  for (const u of body.upsertEdges) {
    assertOwnCanvas(u as { canvasId?: unknown }, canvas.id, `Edge ${u.id}`);
    const merged = parseOr400(CanvasEdge, { label: null, fromSide: null, toSide: null, ...(edgeById.get(u.id) ?? {}), ...u, canvasId: canvas.id }, `Edge ${u.id}`);

    if (!nodeById.has(merged.fromNodeId) || !nodeById.has(merged.toNodeId)) throw badRequest(`Edge ${merged.id} points at a node that does not exist`);
    deletedEdges.delete(merged.id);
    savedEdges.push(merged);
    edgePuts.push({ Put: { TableName: tables.canvases, Item: { ...merged, PK: `CANVAS#${canvas.id}`, SK: `EDGE#${merged.id}`, entityType: 'CanvasEdge', schemaVersion: 1 } } });
  }
  const edgeDeletes: TxItem[] = [...deletedEdges].map((id) => ({ Delete: { TableName: tables.canvases, Key: { PK: `CANVAS#${canvas.id}`, SK: `EDGE#${id}` } } }));
  const nodeDeletes: TxItem[] = [...deletedNodes].map((id) => ({ Delete: { TableName: tables.canvases, Key: { PK: `CANVAS#${canvas.id}`, SK: `NODE#${id}` } } }));

  const graphChanged = nodePuts.length + edgePuts.length + edgeDeletes.length + nodeDeletes.length > 0;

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
