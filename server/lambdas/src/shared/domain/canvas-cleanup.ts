import { DeleteCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { pagedQuery } from '../db/repository';
import { transact, type TxItem } from '../db/tx';
import { HttpError } from '../http/errors';
import { nowIso } from '../db/util';
import { runWithTenant } from '../db/tenant-context';

/*
 * Deferred cleanup of the nodes and edges of soft-deleted canvases.
 *
 * Why a work-queue item: soft delete strips every index attribute from the canvas META row (GSI2/4/5/6), so a tombstoned canvas can not be
 * found again without scanning. The delete request therefore writes a small marker in the SAME transaction as the tombstone:
 *   PK CANVASCLEANUP#<canvasId>, SK META, GSI2PK 'CANVAS#CLEANUP' (a global, un-tenant-prefixed partition, the same device the scheduled-draft
 *   queue uses), GSI2SK `<queuedAt>#<canvasId>`. Tombstone and marker commit together or not at all.
 *
 * The scheduled job (background/canvas-cleanup.ts) drains a bounded amount per run:
 *   - at most `maxCanvases` markers, at most `maxBatches` transactions per canvas, each deleting at most `batchSize` (<= 99) rows;
 *   - every transaction starts with a ConditionCheck that the canvas META row is still soft-deleted, so rows of an active canvas can never
 *     be deleted, even for a bad marker (a marker whose canvas is live or missing is simply dropped without touching any data);
 *   - progress is stored in the data itself (deleted rows are gone), so an interrupted or repeated run just continues; deleting an absent row is
 *     a no-op;
 *   - a canvas that is not finished (budget used up or an error) is moved to the back of the queue so one huge or failing canvas can not
 *     starve the others. The marker is removed only after a fresh query finds the partition empty.
 * The tombstoned canvas stays inaccessible throughout: reads and writes both require a live META row.
 */

export const CLEANUP_PK = 'CANVAS#CLEANUP';
const TX_MAX = 100;

export const cleanupMarkerItem = (canvasId: string, at = nowIso()): TxItem => ({
  Put: { TableName: tables.canvases, Item: { PK: `CANVASCLEANUP#${canvasId}`, SK: 'META', id: canvasId, canvasId, queuedAt: at, GSI2PK: CLEANUP_PK, GSI2SK: `${at}#${canvasId}`, entityType: 'CanvasCleanup', schemaVersion: 1 } },
});

const notDeleted = new HttpError('conflict', 'canvas is not deleted');
const metaKey = (canvasId: string) => ({ PK: `CANVAS#${canvasId}`, SK: 'META' });
const markerKey = (canvasId: string) => ({ PK: `CANVASCLEANUP#${canvasId}`, SK: 'META' });
/** True only while the META row exists and carries a non-null deletedAt. */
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

/** Runs without a tenant context (the queue is global); each canvas is processed inside its own tenant. */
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
            // Guard failed: the canvas is live (or gone). Nothing was deleted; drop the bogus marker and leave the data alone.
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
