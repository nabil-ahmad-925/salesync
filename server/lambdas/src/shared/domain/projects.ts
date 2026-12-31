import { projectRepo, projectColumnPk, boardColumnRepo, dealRepo, userRepo } from '../db/repos';
import { rankBetween } from '../db/rank';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { badRequest, conflict, notFound } from '../http/errors';
import { transact, type TxItem } from '../db/tx';
import type { PortfolioProject } from '../types/project-board';


export async function appendRank(columnId: string, excludeId?: string): Promise<string> {
  const page = await projectRepo.query({ index: 'GSI4', pk: projectColumnPk(columnId), forward: false, limit: 2, filter: (p) => p.id !== excludeId });
  return rankBetween(page.items[0]?.rank ?? null, null);
}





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
export async function assertMembersExist(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const unique = [...new Set(ids)];
  if ((await userRepo.getMany(unique)).length !== unique.length) throw notFound('member');
}
export function assertDateRange(startDate: string | null | undefined, endDate: string | null | undefined): void {
  if (startDate && endDate && startDate > endDate) throw badRequest('startDate must not be after endDate');
}


export const MAX_TX_ITEMS = 100;
export function assertTxSize(items: readonly unknown[]): void {
  if (items.length > MAX_TX_ITEMS) throw badRequest(`This change touches ${items.length} records, which is more than the ${MAX_TX_ITEMS} one atomic write allows; reduce the number of assignees`);
}





export const PROJECT_LIVE = {
  expr: '(attribute_not_exists(deletedAt) OR deletedAt = :live) AND (attribute_not_exists(deleteStartedAt) OR deleteStartedAt = :live)',
  values: { ':live': null } as Record<string, unknown>,
};


export async function requireLiveProject(id: string) {
  const p = await projectRepo.require(id, 'project');
  if (p.deleteStartedAt) throw notFound('project');
  return p;
}


export const requireColumn = (id: string) => boardColumnRepo.require(id, 'column');

const isTxConflict = (e: unknown) => e instanceof TransactionCanceledException
  && (e.CancellationReasons ?? []).some((r) => r.Code === 'TransactionConflict') && !(e.CancellationReasons ?? []).some((r) => r.Code === 'ConditionalCheckFailed');




export async function transactRetrying(items: TxItem[], onCancel?: Parameters<typeof transact>[1]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await transact(items, onCancel); }
    catch (e) {
      if (attempt >= 6 || !isTxConflict(e)) throw e;
      await new Promise((r) => setTimeout(r, 15 * 2 ** attempt));
    }
  }
}
