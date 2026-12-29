import { projectRepo, projectColumnPk, boardColumnRepo, dealRepo } from '../db/repos';
import { rankBetween } from '../db/rank';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { badRequest, conflict, notFound } from '../http/errors';
import { transact, type TxItem } from '../db/tx';
import type { PortfolioProject } from '../types/project-board';

/** Rank assigned to a card appended to the bottom of a column. Reads only the current last card. */
export async function appendRank(columnId: string, excludeId?: string): Promise<string> {
  const page = await projectRepo.query({ index: 'GSI4', pk: projectColumnPk(columnId), forward: false, limit: 2, filter: (p) => p.id !== excludeId });
  return rankBetween(page.items[0]?.rank ?? null, null);
}

/**
 * Rank that places a card immediately before `beforeId` inside `columnId`.
 * Reads only the target card and its one predecessor, never the whole column.
 */
export async function rankBefore(columnId: string, beforeId: string, movingId: string): Promise<string> {
  const before = await projectRepo.get(beforeId);
  if (!before || before.isArchived || before.columnId !== columnId) throw badRequest('beforeId is not in that column');
  if (before.id === movingId) throw badRequest('beforeId cannot be the project being moved');
  const prev = await projectRepo.query({
    index: 'GSI4', pk: projectColumnPk(columnId), skBetween: ['0', `${before.rank}#${before.id}`], forward: false, limit: 3,
    filter: (p) => p.id !== movingId && p.id !== before.id,
  });
  const lower = prev.items[0]?.rank ?? null;
  if (lower !== null && lower >= before.rank) throw conflict('The board changed while reordering, reload and retry');
  return rankBetween(lower, before.rank);
}

export interface Progress { source: 'tasks' | 'checklist'; done: number; total: number; percent: number }
/**
 * Deterministic project progress. `progressSource` picks exactly ONE source of truth:
 *  - 'tasks'     doneTaskCount / taskCount (counters written in the same transaction as every task write)
 *  - 'checklist' done checklist items / checklist length
 * percent = round(done / total * 100), and 0 when total is 0 (a project with nothing to do is 0%, not 100%).
 */
export function computeProgress(p: Pick<PortfolioProject, 'progressSource' | 'taskCount' | 'doneTaskCount' | 'checklist'>): Progress {
  const total = p.progressSource === 'checklist' ? p.checklist.length : p.taskCount;
  const done = p.progressSource === 'checklist' ? p.checklist.filter((c) => c.done).length : Math.min(p.doneTaskCount, p.taskCount);
  return { source: p.progressSource, done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

export async function assertDealsExist(ids: string[] | undefined): Promise<void> {
  if (!ids?.length) return;
  const unique = [...new Set(ids)];
  if ((await dealRepo.getMany(unique)).length !== unique.length) throw notFound('linked deal');
}
export function assertDateRange(startDate: string | null | undefined, endDate: string | null | undefined): void {
  if (startDate && endDate && startDate > endDate) throw badRequest('startDate must not be after endDate');
}

/** DynamoDB's hard limit for one TransactWriteItems call. */
export const MAX_TX_ITEMS = 100;
export function assertTxSize(items: readonly unknown[]): void {
  if (items.length > MAX_TX_ITEMS) throw badRequest(`This change touches ${items.length} records, which is more than the ${MAX_TX_ITEMS} one atomic write allows; reduce the number of assignees`);
}

/**
 * Condition for project mutations: the project must not be soft-deleted and deletion must not have started.
 * Every project write (update, move, archive, unarchive, delete-begin) carries it next to the version check.
 */
export const PROJECT_LIVE = {
  expr: '(attribute_not_exists(deletedAt) OR deletedAt = :live) AND (attribute_not_exists(deleteStartedAt) OR deleteStartedAt = :live)',
  values: { ':live': null } as Record<string, unknown>,
};

/** A project that is being deleted is treated as already gone by everything except the delete retry itself. */
export async function requireLiveProject(id: string) {
  const p = await projectRepo.require(id, 'project');
  if (p.deleteStartedAt) throw notFound('project');
  return p;
}

/** Column references are always read through the tenant-scoped repository: a foreign or missing id is "not found". */
export const requireColumn = (id: string) => boardColumnRepo.require(id, 'column');

const isTxConflict = (e: unknown) => e instanceof TransactionCanceledException
  && (e.CancellationReasons ?? []).some((r) => r.Code === 'TransactionConflict') && !(e.CancellationReasons ?? []).some((r) => r.Code === 'ConditionalCheckFailed');
/**
 * transact() with a bounded retry for DynamoDB `TransactionConflict` (another in-flight transaction holds one of the items).
 * That is a transient "try again", not a condition failure; the guards are re-evaluated on every attempt.
 */
export async function transactRetrying(items: TxItem[], onCancel?: Parameters<typeof transact>[1]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await transact(items, onCancel); }
    catch (e) {
      if (attempt >= 6 || !isTxConflict(e)) throw e;
      await new Promise((r) => setTimeout(r, 15 * 2 ** attempt));
    }
  }
}
