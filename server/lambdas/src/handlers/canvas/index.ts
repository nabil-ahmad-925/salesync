import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { canvasFolderRepo, canvasRepo } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { transact, type TxItem } from '../../shared/db/tx';
import { newId, nowIso } from '../../shared/db/util';
import { rankBetween } from '../../shared/db/rank';
import { searchPk } from '../../shared/db/repos';
import { pageLimit } from '../../shared/http/list';
import { badRequest, conflict, HttpError } from '../../shared/http/errors';
import { Canvas, CanvasChangesInput, CanvasEdge, CanvasFolder, CanvasNode, CreateCanvasInput, CreateFolderInput, UpdateCanvasInput } from '../../shared/types/canvas';
import { normalize } from '../../shared/db/util';

const router = createRouter();

               
router.get('/canvas-folders', withAuth('canvas:read', NoBody, async () => ({ items: (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).sort((a, b) => a.rank.localeCompare(b.rank)) })));
router.post('/canvas-folders', withAuth('canvas:write', CreateFolderInput, async (req, body) => {
  if (body.parentId) await canvasFolderRepo.require(body.parentId, 'folder');
  const siblings = (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).filter((f) => f.parentId === body.parentId);
  const now = nowIso();
  return canvasFolderRepo.create(CanvasFolder.parse({ id: newId(), parentId: body.parentId, name: body.name, rank: rankBetween(siblings.map((f) => f.rank).sort().at(-1) ?? null, null), createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}, { status: 201 }));
router.patch('/canvas-folders/{id}', withAuth('canvas:write', CreateFolderInput.partial(), async (req, body) => {
  await canvasFolderRepo.require(req.params.id!, 'folder');
  if (body.parentId === req.params.id) throw badRequest('A folder cannot contain itself');
  return canvasFolderRepo.update(req.params.id!, body);
}));
router.delete('/canvas-folders/{id}', withAuth('canvas:delete', NoBody, async (req) => {
  const folder = await canvasFolderRepo.require(req.params.id!, 'folder');
  const kids = (await canvasFolderRepo.all('TYPE#CANVAS_FOLDER', { index: 'GSI2' })).some((f) => f.parentId === folder.id);
  const canvases = await canvasRepo.query({ index: 'GSI4', pk: `CANVAS#FOLDER#${folder.id}`, limit: 1 });
  if (kids || canvases.items.length) throw conflict('Move or delete what is inside this folder first');
  await transact([canvasFolderRepo.buildSoftDelete(folder)]);
  return { ok: true };
}));

                
router.get('/canvases', withAuth('canvas:read', NoBody, async (req) => {
  const q = req.query.q?.trim();
  if (q && q.length >= 2) return canvasRepo.query({ index: 'GSI5', pk: searchPk('CANVAS', q), skBegins: normalize(q), limit: pageLimit(req.query), forward: true });
  const where = req.query.archived === 'true' ? 'archived' : (req.query.folderId || 'root');
  return canvasRepo.query({ index: 'GSI4', pk: `CANVAS#FOLDER#${where}`, limit: pageLimit(req.query), cursor: req.query.cursor, filter: req.query.tag ? (c) => c.tags.includes(req.query.tag!) : undefined, forward: true });
}));
router.post('/canvases', withAuth('canvas:write', CreateCanvasInput, async (req, body) => {
  if (body.folderId) await canvasFolderRepo.require(body.folderId, 'folder');
  const now = nowIso();
  return canvasRepo.create(Canvas.parse({ id: newId(), folderId: body.folderId, title: body.title, tags: body.tags, isArchived: false, viewport: { x: 0, y: 0, zoom: 1 }, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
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
                                                                                   
router.get('/canvases/{id}', withAuth('canvas:read', NoBody, (req) => loadCanvas(req.params.id!)));
router.patch('/canvases/{id}', withAuth('canvas:write', UpdateCanvasInput, async (req, body) => {
  await canvasRepo.require(req.params.id!, 'canvas');
  if (body.folderId) await canvasFolderRepo.require(body.folderId, 'folder');
  return canvasRepo.update(req.params.id!, body);
}));
router.delete('/canvases/{id}', withAuth('canvas:delete', NoBody, async (req) => {
  await transact([canvasRepo.buildSoftDelete(await canvasRepo.require(req.params.id!, 'canvas'))]);
  return { ok: true };
}));

const nodeItem = (n: CanvasNode, prevVersion: number | null): TxItem => ({
  Put: {
    TableName: tables.canvases, Item: { ...n, PK: `CANVAS#${n.canvasId}`, SK: `NODE#${n.id}`, entityType: 'CanvasNode', schemaVersion: 1 },
    ...(prevVersion === null ? { ConditionExpression: 'attribute_not_exists(pk)' } : { ConditionExpression: '#v = :v', ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':v': prevVersion } }),
  },
});

   
                                                                                                                
                                                                                                             
   
router.post('/canvases/{id}/changes', withAuth('canvas:write', CanvasChangesInput, async (req, body) => {
  const { canvas, nodes: existingNodes, edges: existingEdges } = await loadCanvas(req.params.id!);
  const nodeById = new Map(existingNodes.map((n) => [n.id, n]));
  const edgeById = new Map(existingEdges.map((e) => [e.id, e]));
  const stale = body.upsertNodes.filter((u) => { const cur = nodeById.get(u.id); return cur && u.version !== undefined && u.version !== cur.version; }).map((u) => u.id);
  if (stale.length) throw new HttpError('conflict', 'Some nodes changed since you loaded them', { staleNodeIds: stale, current: stale.map((id) => nodeById.get(id)) });

  const items: TxItem[] = [];
  const savedNodes: CanvasNode[] = [];
  for (const u of body.upsertNodes) {
    const cur = nodeById.get(u.id);
    const merged = CanvasNode.parse({ width: 240, height: 120, zIndex: 0, color: null, ...(cur ?? {}), ...u, canvasId: canvas.id, version: (cur?.version ?? -1) + 1 });
    savedNodes.push(merged); nodeById.set(merged.id, merged);
    items.push(nodeItem(merged, cur ? cur.version : null));
  }
  const deletedNodes = new Set(body.deleteNodeIds);
  for (const id of deletedNodes) { nodeById.delete(id); items.push({ Delete: { TableName: tables.canvases, Key: { PK: `CANVAS#${canvas.id}`, SK: `NODE#${id}` } } }); }
  const deletedEdges = new Set(body.deleteEdgeIds);
  for (const e of existingEdges) if (deletedNodes.has(e.fromNodeId) || deletedNodes.has(e.toNodeId)) deletedEdges.add(e.id);                                       
  const savedEdges: CanvasEdge[] = [];
  for (const u of body.upsertEdges) {
    const merged = CanvasEdge.parse({ label: null, fromSide: null, toSide: null, ...(edgeById.get(u.id) ?? {}), ...u, canvasId: canvas.id });
    if (!nodeById.has(merged.fromNodeId) || !nodeById.has(merged.toNodeId)) throw badRequest(`Edge ${merged.id} points at a node that does not exist`);
    deletedEdges.delete(merged.id);
    savedEdges.push(merged);
    items.push({ Put: { TableName: tables.canvases, Item: { ...merged, PK: `CANVAS#${canvas.id}`, SK: `EDGE#${merged.id}`, entityType: 'CanvasEdge', schemaVersion: 1 } } });
  }
  for (const id of deletedEdges) if (edgeById.has(id)) items.push({ Delete: { TableName: tables.canvases, Key: { PK: `CANVAS#${canvas.id}`, SK: `EDGE#${id}` } } });
  if (body.viewport) items.push(canvasRepo.buildUpdate(canvas, { viewport: body.viewport }).item);

                                                                                                            
  for (let i = 0; i < items.length; i += 100) await transact(items.slice(i, i + 100));
  return { nodes: savedNodes, edges: savedEdges, deletedNodeIds: [...deletedNodes], deletedEdgeIds: [...deletedEdges] };
}));

export const handler = router.handle;
