import { DeleteCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { pagedQuery } from '../db/repository';
import { transact, type TxItem } from '../db/tx';
import { HttpError } from '../http/errors';
import { nowIso } from '../db/util';
import { runWithTenant } from '../db/tenant-context';




















export const CLEANUP_PK = 'CANVAS#CLEANUP';
const TX_MAX = 100;

export const cleanupMarkerItem = (canvasId: string, at = nowIso()): TxItem => ({
  Put: { TableName: tables.canvases, Item: { PK: `CANVASCLEANUP#${canvasId}`, SK: 'META', id: canvasId, canvasId, queuedAt: at, GSI2PK: CLEANUP_PK, GSI2SK: `${at}#${canvasId}`, entityType: 'CanvasCleanup', schemaVersion: 1 } },
});

const notDeleted = new HttpError('conflict', 'canvas is not deleted');
const metaKey = (canvasId: string) => ({ PK: `CANVAS#${canvasId}`, SK: 'META' });
const markerKey = (canvasId: string) => ({ PK: `CANVASCLEANUP#${canvasId}`, SK: 'META' });

const STILL_DELETED = 'attribute_exists(pk) AND attribute_exists(deletedAt) AND deletedAt <> :live';

async function readChildren(canvasId: string, limit: number): Promise<{ PK: string; SK: string }[]> {
  const res = await doc.send(new QueryCommand({ TableName: tables.canvases, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `CANVAS#${canvasId}` }, Limit: limit }));
  return (res.Items ?? []).map((i) => String(i.GSI6SK)).filter((sk) => sk.startsWith('NODE#') || sk.startsWith('EDGE#')).map((SK) => ({ PK: `CANVAS#${canvasId}`, SK }));
}

async function requeue(canvasId: string): Promise<void> {
  const at = nowIso();
  await doc.send(new UpdateCommand({
    TableName: tables.canvases, Key: markerKey(canvasId), UpdateExpression: 'SET GSI2SK = :s', ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeValues: { ':s': `${at}#${canvasId}` },
  })).catch(() => undefined);
}

export interface CleanupOptions { maxCanvases?: number; maxBatches?: number; batchSize?: number }
export interface CleanupResult { canvases: number; completed: number; deletedRows: number }


export async function cleanupDeletedCanvases(opts: CleanupOptions = {}): Promise<CleanupResult> {
  const maxCanvases = opts.maxCanvases ?? 5; const maxBatches = opts.maxBatches ?? 20; const batchSize = Math.min(opts.batchSize ?? TX_MAX - 1, TX_MAX - 1);
  const queue = await pagedQuery({ index: 'GSI2', pk: CLEANUP_PK, limit: maxCanvases, forward: true }, (r) => r as { id: string; tenantId: string }, tables.canvases);
  const out: CleanupResult = { canvases: 0, completed: 0, deletedRows: 0 };
  for (const marker of queue.items) {
    out.canvases++;
    try {
      await runWithTenant(marker.tenantId, async () => {
        let finished = false;
        for (let b = 0; b < maxBatches; b++) {
          const rows = await readChildren(marker.id, batchSize);
          if (rows.length === 0) { finished = true; break; }
          const guard: TxItem = { ConditionCheck: { TableName: tables.canvases, Key: metaKey(marker.id), ConditionExpression: STILL_DELETED, ExpressionAttributeValues: { ':live': null } } };
          try {
            await transact([guard, ...rows.map((Key): TxItem => ({ Delete: { TableName: tables.canvases, Key } }))], () => notDeleted);
          } catch (e) {

            if (e !== notDeleted) throw e;
            await dropMarker(marker.id); out.completed++; return;
          }
          out.deletedRows += rows.length;
        }
        if (finished) { await dropMarker(marker.id); out.completed++; } else await requeue(marker.id);
      });
    } catch (e) {
      console.error('canvas cleanup failed', marker.id, e);
      await runWithTenant(marker.tenantId, () => requeue(marker.id)).catch(() => undefined);
    }
  }
  return out;
}

async function dropMarker(canvasId: string): Promise<void> {
  await doc.send(new DeleteCommand({ TableName: tables.canvases, Key: markerKey(canvasId) }));
}
