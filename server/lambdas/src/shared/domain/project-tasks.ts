import { z } from 'zod';
import { projectRepo, projectTaskRepo, taskIndexPk, taskSortKey, userRepo, NO_DUE_DATE } from '../db/repos';
import { pagedQuery } from '../db/repository';
import { tables } from '../db/client';
import { eventItem, diffChanges, type TxItem } from '../db/tx';
import { decodeCursor, encodeCursor, newId, nowIso } from '../db/util';
import { conflict, notFound, HttpError } from '../http/errors';
import { Id } from '../types/primitives';
import type { PortfolioProject } from '../types/project-board';
import type { CreateProjectTaskInput, ProjectTask, UpdateProjectTaskInput } from '../types/project-task';
import { assertDateRange, assertTxSize, PROJECT_LIVE, requireColumn, requireLiveProject, transactRetrying } from './projects';

const TASK_EVENT_FIELDS = ['subject', 'phaseId', 'groupId', 'startDate', 'dueDate', 'assigneeIds', 'priority', 'done'] as const;

/** One link item per assignee, written under the task's own partition so it can be indexed by GSI1. */
const AssigneeLink = z.object({ taskId: Id, userId: Id, projectId: Id, phaseId: Id.nullable(), priority: z.string().nullable() });
const linkPut = (t: ProjectTask, userId: string): TxItem => ({
  Put: {
    TableName: tables.projectTasks,
    Item: {
      PK: `PTASK#${t.id}`, SK: `ASSIGNEE#${userId}`, GSI1PK: taskIndexPk.assignee(userId, t.done), GSI1SK: taskSortKey(t),
      taskId: t.id, userId, projectId: t.projectId, phaseId: t.phaseId, priority: t.priority, done: t.done, _entityType: 'ProjectTaskAssignee', schemaVersion: 1,
    },
  },
});
const linkDelete = (taskId: string, userId: string): TxItem => ({ Delete: { TableName: tables.projectTasks, Key: { PK: `PTASK#${taskId}`, SK: `ASSIGNEE#${userId}` } } });

/**
 * Lifecycle guard on the project row, included in EVERY task transaction (create, update, done/undone, delete) so DynamoDB
 * evaluates it atomically with the task write. It fails if the project is archived, soft-deleted, or has started deletion.
 * Project archive and delete-begin are writes to that same row, so DynamoDB serialises them against this guard: a task
 * write either commits before the project change (and is then visible to the delete cascade) or is rejected.
 * With deltas it is also the counter update (ADD), otherwise a ConditionCheck. `bypass` (delete cascade only) just
 * requires the row to exist.
 */
function projectGuard(projectId: string, deltas: { total: number; done: number } | null, bypass = false): TxItem {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  let condition = 'attribute_exists(pk)';
  if (!bypass) {
    Object.assign(names, { '#del': 'deletedAt', '#ds': 'deleteStartedAt', '#arch': 'isArchived' });
    Object.assign(values, { ':nul': null, ':no': false });
    condition += ' AND (attribute_not_exists(#del) OR #del = :nul) AND (attribute_not_exists(#ds) OR #ds = :nul) AND #arch = :no';
  }
  const Key = { PK: `PROJECT#${projectId}`, SK: 'META' };
  const opt = (o: Record<string, unknown>) => (Object.keys(o).length ? o : undefined);
  if (!deltas || (deltas.total === 0 && deltas.done === 0)) {
    return { ConditionCheck: { TableName: tables.projects, Key, ConditionExpression: condition, ExpressionAttributeNames: opt(names) as Record<string, string>, ExpressionAttributeValues: opt(values) } };
  }
  return {
    Update: {
      TableName: tables.projects, Key, UpdateExpression: 'ADD #t :t, #dn :d', ConditionExpression: condition,
      ExpressionAttributeNames: { ...names, '#t': 'taskCount', '#dn': 'doneTaskCount' }, ExpressionAttributeValues: { ...values, ':t': deltas.total, ':d': deltas.done },
    },
  };
}
const GUARD_MSG = 'Project is archived or being deleted';

export async function assertTaskReferences(input: { phaseId?: string | null; assigneeIds?: string[] }): Promise<void> {
  if (input.phaseId) await requireColumn(input.phaseId).catch(() => { throw notFound('phase'); });
  if (input.assigneeIds?.length) {
    const unique = [...new Set(input.assigneeIds)];
    if ((await userRepo.getMany(unique)).length !== unique.length) throw notFound('assignee');
  }
}

export async function createTask(input: CreateProjectTaskInput, actorId: string): Promise<ProjectTask> {
  const project = await requireLiveProject(input.projectId);
  if (project.isArchived) throw conflict('Project is archived; unarchive it before adding tasks');
  assertDateRange(input.startDate, input.dueDate);
  await assertTaskReferences(input);
  const now = nowIso();
  const done = input.done ?? false;
  const task: ProjectTask = {
    id: newId(), projectId: input.projectId, phaseId: input.phaseId, groupId: input.groupId, subject: input.subject, done, doneAt: done ? now : null,
    startDate: input.startDate, dueDate: input.dueDate, assigneeIds: [...new Set(input.assigneeIds)], priority: input.priority, notesCount: 0, version: 0,
    createdAt: now, updatedAt: now, createdBy: actorId, deletedAt: null,
  };
  const items = [
    projectTaskRepo.buildPut(task), ...task.assigneeIds.map((u) => linkPut(task, u)),
    projectGuard(task.projectId, { total: 1, done: done ? 1 : 0 }),
    eventItem({ entityType: 'project_task', entityId: task.id, actorId, type: 'created', meta: { projectId: task.projectId, subject: task.subject } }),
  ];
  assertTxSize(items);
  await transactRetrying(items, (idx) => (idx === 1 + task.assigneeIds.length ? conflict(GUARD_MSG) : undefined));
  return task;
}

/**
 * Which assignee link rows an update must write. Links are denormalised (done partition, due-date sort key, priority, phase),
 * so existing links are refreshed only when the assignee SET changed or one of those indexed values changed; sets are compared
 * as sets, so reordering or duplicates never cause writes. A plain edit (e.g. the subject) writes no link rows at all.
 */
export function planAssigneeLinks(existing: ProjectTask, next: ProjectTask): { put: string[]; remove: string[] } {
  const before = new Set(existing.assigneeIds);
  const after = new Set(next.assigneeIds);
  const refreshExisting = existing.done !== next.done || existing.dueDate !== next.dueDate || existing.priority !== next.priority || existing.phaseId !== next.phaseId;
  return {
    put: [...after].filter((u) => refreshExisting || !before.has(u)),
    remove: [...before].filter((u) => !after.has(u)),
  };
}

export async function updateTask(existing: ProjectTask, input: UpdateProjectTaskInput, actorId: string): Promise<ProjectTask> {
  const { version, ...patch } = input;
  const next0 = { ...existing, ...patch };
  assertDateRange(next0.startDate, next0.dueDate);
  await assertTaskReferences({ phaseId: patch.phaseId, assigneeIds: patch.assigneeIds });
  const fields: Record<string, unknown> = { ...patch };
  if (patch.assigneeIds) fields.assigneeIds = [...new Set(patch.assigneeIds)];
  if (patch.done !== undefined) fields.doneAt = patch.done ? (existing.done ? existing.doneAt : nowIso()) : null;
  // The version condition also rejects a task that was soft-deleted after we read it (soft delete bumps the version),
  // so an update can never resurrect a deleted task's index keys.
  const { item, next } = projectTaskRepo.buildUpdate(existing, fields, { expectedVersion: version });
  const plan = planAssigneeLinks(existing, next);
  const links: TxItem[] = [...plan.put.map((u) => linkPut(next, u)), ...plan.remove.map((u) => linkDelete(existing.id, u))];
  const doneDelta = (next.done ? 1 : 0) - (existing.done ? 1 : 0);
  const changes = diffChanges(existing, next, TASK_EVENT_FIELDS);
  const items = [
    item, ...links, projectGuard(existing.projectId, { total: 0, done: doneDelta }),
    ...(changes.length ? [eventItem({ entityType: 'project_task', entityId: existing.id, actorId, type: 'updated', changes, meta: { projectId: existing.projectId } })] : []),
  ];
  assertTxSize(items);
  await transactRetrying(items, (idx) => (idx === 1 + links.length ? conflict(GUARD_MSG) : undefined));
  return next;
}

/** Soft delete that also requires the exact version we read and bumps it, so racing updates/deletes of the same task conflict. */
function softDeleteTask(existing: ProjectTask): TxItem {
  const item = projectTaskRepo.buildSoftDelete(existing);
  const u = item.Update!;
  u.UpdateExpression = u.UpdateExpression!.replace(/^SET /, 'SET #ver = :nv, ');
  u.ConditionExpression += ' AND #ver = :ver AND (attribute_not_exists(#d) OR #d = :nul)';
  u.ExpressionAttributeNames = { ...u.ExpressionAttributeNames, '#ver': 'version' };
  u.ExpressionAttributeValues = { ...u.ExpressionAttributeValues, ':ver': existing.version, ':nv': existing.version + 1, ':nul': null };
  return item;
}

export async function deleteTask(existing: ProjectTask, actorId: string, opts: { cascade?: boolean } = {}): Promise<void> {
  const items = [
    softDeleteTask(existing), ...existing.assigneeIds.map((u) => linkDelete(existing.id, u)),
    projectGuard(existing.projectId, { total: -1, done: existing.done ? -1 : 0 }, opts.cascade),
    eventItem({ entityType: 'project_task', entityId: existing.id, actorId, type: 'deleted', meta: { projectId: existing.projectId, subject: existing.subject } }),
  ];
  assertTxSize(items);
  await transactRetrying(items, (idx) => (idx === 1 + existing.assigneeIds.length ? conflict(GUARD_MSG) : undefined));
}

export async function getTask(id: string): Promise<ProjectTask> {
  const task = await projectTaskRepo.require(id, 'task');
  const project = await projectRepo.get(task.projectId);
  if (!project || project.deleteStartedAt) throw notFound('task');
  if (project.isArchived) throw conflict('Project is archived; unarchive it to access its tasks');
  return task;
}

export interface CascadeOpts { maxPages?: number; pageSize?: number }
/**
 * Soft-delete every remaining task of a project. Only called after delete has begun, so no task write can race it.
 * Throws a retryable 409 if the page budget runs out while tasks remain, so the caller never finalises a project that
 * still has tasks; the next DELETE resumes from the remaining tasks.
 */
export async function deleteTasksOfProject(projectId: string, actorId: string, opts: CascadeOpts = {}): Promise<void> {
  const maxPages = opts.maxPages ?? 10_000;
  const pageSize = opts.pageSize ?? 25;
  let pages = 0;
  for (const done of [false, true]) {
    const pk = taskIndexPk.project(projectId, done);
    for (;;) {
      if (pages >= maxPages) {
        if ((await projectTaskRepo.query({ index: 'GSI4', pk, limit: 1 })).items.length) throw conflict('Project deletion is still removing tasks; retry the delete to continue');
        break;
      }
      pages++;
      const page = await projectTaskRepo.query({ index: 'GSI4', pk, limit: pageSize });
      if (!page.items.length) break;
      for (const t of page.items) {
        try { await deleteTask(t, actorId, { cascade: true }); }
        catch (e) { if (!(e instanceof HttpError && e.status === 409)) throw e; /* changed or already removed: the next page read sees the truth */ }
      }
    }
  }
}

/**
 * Step 1 of project deletion: atomically mark the project as deleting. It is a normal versioned project write guarded by
 * PROJECT_LIVE, and every task transaction guards on the same row, so once this commits no task create/update/delete can
 * commit. Idempotent: a retry after a partial failure finds the marker already set and skips it.
 */
export async function beginProjectDelete(p: PortfolioProject): Promise<PortfolioProject> {
  if (p.deleteStartedAt) return p;
  const { item, next } = projectRepo.buildUpdate(p, { deleteStartedAt: nowIso() }, { condition: { expr: PROJECT_LIVE.expr, values: PROJECT_LIVE.values } });
  try { await transactRetrying([item]); }
  catch (e) {
    if (!(e instanceof HttpError && e.status === 409)) throw e;
    // Lost a race (another delete, an archive, an edit). Decide from the persisted row, never from our stale copy.
    const fresh = await projectRepo.get(p.id);
    if (!fresh) throw notFound('project');
    if (fresh.deleteStartedAt) return fresh;       // someone else already began deleting: join them
    throw e;
  }
  return next;
}

/**
 * Final step: soft-delete + `deleted` event in ONE transaction, and only if the persisted row is still live AND marked
 * deleting. The condition is what makes it exactly-once: of any number of concurrent/repeated final attempts only the first
 * can satisfy it, so the event is written once; the rest see the project as gone.
 */
function finalizeProjectDeleteItem(p: PortfolioProject): TxItem {
  const item = projectRepo.buildSoftDelete(p);
  const u = item.Update!;
  u.ConditionExpression += ' AND (attribute_not_exists(#d) OR #d = :nul) AND attribute_exists(#ds) AND #ds <> :nul';
  u.ExpressionAttributeNames = { ...u.ExpressionAttributeNames, '#ds': 'deleteStartedAt' };
  u.ExpressionAttributeValues = { ...u.ExpressionAttributeValues, ':nul': null };
  return item;
}

/**
 * Retryable project deletion: mark -> cascade tasks -> finalize. Each step is safe to repeat, and a retry always works from
 * the persisted project (not the caller's copy). If finalize fails for any reason the project stays "deleting" (hidden,
 * write-locked, not soft-deleted) and the next DELETE resumes; a project that was completed meanwhile is "not found".
 */
export async function deleteProject(p: PortfolioProject, actorId: string, cascade: CascadeOpts = {}): Promise<void> {
  await beginProjectDelete(p);
  await deleteTasksOfProject(p.id, actorId, cascade);
  const current = await projectRepo.get(p.id);          // soft-deleted -> null
  if (!current || !current.deleteStartedAt) throw notFound('project');
  await transactRetrying(
    [finalizeProjectDeleteItem(current), eventItem({ entityType: 'project', entityId: current.id, actorId, type: 'deleted', meta: { title: current.title } })],
    (idx) => (idx === 0 ? notFound('project') : undefined),
  );
}

/** Max extra index reads a single list call makes to refill a page after skipping tasks of non-live projects. */
const MAX_FILL_ROUNDS = 20;
/** Drops tasks whose project is archived, deleting or soft-deleted. One batched read per index page, never per task. */
async function withLiveParents(tasks: ProjectTask[]): Promise<ProjectTask[]> {
  if (!tasks.length) return tasks;
  const live = new Set((await projectRepo.getMany(tasks.map((t) => t.projectId))).filter((p) => !p.isArchived && !p.deleteStartedAt).map((p) => p.id));
  return tasks.filter((t) => live.has(t.projectId));
}

export interface TaskFilters {
  status: 'open' | 'done' | 'all'; priority?: string; assigneeId?: string; projectId?: string; phaseId?: string; dueFrom?: string; dueTo?: string;
}
/**
 * Task list. Always an index query (never a scan):
 *  - assignee given  -> GSI1 link partition for that user
 *  - project given   -> GSI4 project partition
 *  - otherwise       -> GSI2 tenant partition
 * Each partition is split by done flag, ordered by due date (undated last) then id. status=all reads the open
 * partition first and then the done partition. A due window becomes a sort-key range. The cursor is opaque.
 */
export async function listTasks(f: TaskFilters, limit: number, cursor: string | undefined): Promise<{ items: ProjectTask[]; nextCursor?: string }> {
  const streams = f.status === 'all' ? [false, true] : [f.status === 'done'];
  const start = decodeCursor(cursor) as { s?: boolean; c?: string } | undefined;
  let idx = start?.s === undefined ? 0 : Math.max(streams.indexOf(start.s), 0);
  let inner = start?.c;
  const window: [string, string] | undefined = f.dueFrom || f.dueTo ? [f.dueFrom ?? '0', f.dueTo ? `${f.dueTo}#~` : `${NO_DUE_DATE}#`] : undefined;
  const out: ProjectTask[] = [];
  while (idx < streams.length) {
    const done = streams[idx]!;
    for (let round = 0; ; round++) {
      const want = limit - out.length;
      const match = (t: { projectId: string; phaseId: string | null; priority: string | null }) =>
        (!f.projectId || t.projectId === f.projectId) && (!f.phaseId || t.phaseId === f.phaseId) && (!f.priority || t.priority === f.priority);
      let page: { items: ProjectTask[]; nextCursor?: string };
      if (f.assigneeId) {
        const links = await pagedQuery({ index: 'GSI1', pk: taskIndexPk.assignee(f.assigneeId, done), skBetween: window, limit: want, cursor: inner, filter: match }, (r) => AssigneeLink.parse(r), tables.projectTasks);
        const byId = new Map((await projectTaskRepo.getMany(links.items.map((l) => l.taskId))).map((t) => [t.id, t]));
        page = { items: links.items.flatMap((l) => byId.get(l.taskId) ?? []), nextCursor: links.nextCursor };
      } else {
        page = await projectTaskRepo.query(f.projectId
          ? { index: 'GSI4', pk: taskIndexPk.project(f.projectId, done), skBetween: window, limit: want, cursor: inner, filter: match }
          : { index: 'GSI2', pk: taskIndexPk.all(done), skBetween: window, limit: want, cursor: inner, filter: match });
      }
      // The whole underlying page is consumed here, so page.nextCursor is the position after the last index row we looked at:
      // rows dropped because their parent is not live can never cause a gap or a repeat on the next page.
      out.push(...(f.projectId ? page.items : await withLiveParents(page.items)));
      inner = page.nextCursor;
      if (!inner) break;
      if (out.length >= limit || round >= MAX_FILL_ROUNDS) return { items: out, nextCursor: encodeCursor({ s: done, c: inner }) };
    }
    idx++;
    if (out.length >= limit && idx < streams.length) return { items: out, nextCursor: encodeCursor({ s: streams[idx], c: undefined }) };
  }
  return { items: out };
}
