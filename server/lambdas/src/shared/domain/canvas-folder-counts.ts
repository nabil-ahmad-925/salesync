import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { requireTenantId } from '../db/tenant-context';
import { HttpError } from '../http/errors';



















export const COUNTS_VERSION = 1;
const MAX_PAGES = 100;

interface Counts { canvasCount: number; childCount: number }

async function queryTenant(prefix: string, filter: string, values: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let start: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await doc.send(new QueryCommand({
      TableName: tables.canvases, ConsistentRead: true, ExclusiveStartKey: start,
      KeyConditionExpression: 'pk = :t AND begins_with(sk, :p)', FilterExpression: filter, ExpressionAttributeNames: { '#et': '_entityType' },
      ProjectionExpression: 'id, folderId, parentId, deletedAt',
      ExpressionAttributeValues: { ':t': `TENANT#${requireTenantId()}`, ':p': prefix, ...values },
    }));
    out.push(...(res.Items ?? []));
    start = res.LastEvaluatedKey;
    if (!start) return out;
  }
  throw new HttpError('conflict', 'Folder counters are still being initialised for this workspace, retry shortly');
}

async function countAll(): Promise<{ canvases: Map<string, number>; children: Map<string, number> }> {
  const canvases = new Map<string, number>(); const children = new Map<string, number>();

  for (const r of await queryTenant('CANVAS#', '#et = :c', { ':c': 'Canvas' })) {
    if (r.deletedAt || typeof r.folderId !== 'string') continue;
    canvases.set(r.folderId, (canvases.get(r.folderId) ?? 0) + 1);
  }
  for (const r of await queryTenant('CANVASFOLDER#', '#et = :c', { ':c': 'CanvasFolder' })) {
    if (r.deletedAt || typeof r.parentId !== 'string') continue;
    children.set(r.parentId, (children.get(r.parentId) ?? 0) + 1);
  }
  return { canvases, children };
}

const metaKey = (id: string) => ({ PK: `CANVASFOLDER#${id}`, SK: 'META' });


async function initOne(id: string, counts: Counts): Promise<boolean> {
  try {
    await doc.send(new UpdateCommand({
      TableName: tables.canvases, Key: metaKey(id), UpdateExpression: 'SET canvasCount = :c, childCount = :k, countsV = :v',
      ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(countsV)',
      ExpressionAttributeValues: { ':c': counts.canvasCount, ':k': counts.childCount, ':v': COUNTS_VERSION },
    }));
    return true;
  } catch (e) {
    if ((e as { name?: string }).name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}

async function isInitialised(id: string): Promise<boolean | undefined> {
  const res = await doc.send(new GetCommand({ TableName: tables.canvases, Key: metaKey(id), ConsistentRead: true }));
  return res.Item ? res.Item.countsV === COUNTS_VERSION : undefined;
}


export async function ensureFolderCounts(ids: (string | null | undefined)[]): Promise<void> {
  const todo: string[] = [];
  for (const id of new Set(ids.filter((x): x is string => !!x))) if ((await isInitialised(id)) === false) todo.push(id);
  if (!todo.length) return;
  const { canvases, children } = await countAll();
  for (const id of todo) await initOne(id, { canvasCount: canvases.get(id) ?? 0, childCount: children.get(id) ?? 0 });
}


export async function backfillFolderCounts(maxFolders = 200): Promise<{ initialised: number; remaining: number }> {
  const folders = await queryTenant('CANVASFOLDER#', '#et = :c', { ':c': 'CanvasFolder' });
  const pending: string[] = [];
  for (const f of folders) if ((await isInitialised(String(f.id))) === false) pending.push(String(f.id));
  if (!pending.length) return { initialised: 0, remaining: 0 };
  const { canvases, children } = await countAll();
  let initialised = 0;
  for (const id of pending.slice(0, maxFolders)) if (await initOne(id, { canvasCount: canvases.get(id) ?? 0, childCount: children.get(id) ?? 0 })) initialised++;
  return { initialised, remaining: Math.max(pending.length - maxFolders, 0) };
}
