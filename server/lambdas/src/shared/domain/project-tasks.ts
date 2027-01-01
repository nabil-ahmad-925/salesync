import { z } from 'zod';
import { projectRepo, projectTaskRepo, taskIndexPk, taskSortKey, userRepo, NO_DUE_DATE } from '../db/repos';
import { pagedQuery } from '../db/repository';
import { tables } from '../db/client';
import { eventItem, diffChanges, type TxItem } from '../db/tx';
import { decodeCursor, encodeCursor, newId, nowIso } from '../db/util';
import { badRequest, conflict, notFound, HttpError } from '../http/errors';
import { Id } from '../types/primitives';
import type { PortfolioProject } from '../types/project-board';
import type { CreateProjectTaskInput, ProjectTask, UpdateProjectTaskInput } from '../types/project-task';
import { assertDateRange, assertTxSize, PROJECT_LIVE, requireColumn, requireLiveProject, transactRetrying } from './projects';

const TASK_EVENT_FIELDS = ['subject', 'phaseId', 'groupId', 'startDate', 'dueDate', 'assigneeIds', 'priority', 'done', 'description', 'milestone', 'dependsOn'] as const;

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

function projectGuard(projectId: string, deltas: { total: number; done: number } | null, bypass = false, completed: 'any' | 'refuse' | 'reopen' = 'any'): TxItem {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  let condition = 'attribute_exists(pk)';
  if (!bypass) {
    Object.assign(names, { '#del': 'deletedAt', '#ds': 'deleteStartedAt', '#arch': 'isArchived' });
    Object.assign(values, { ':nul': null, ':no': false });
    condition += ' AND (attribute_not_exists(#del) OR #del = :nul) AND (attribute_not_exists(#ds) OR #ds = :nul) AND #arch = :no';
  }
  if (completed === 'refuse') {
    Object.assign(names, { '#co': 'completedOn' }); Object.assign(values, { ':nul': null });
    condition += ' AND (attribute_not_exists(#co) OR #co = :nul)';
  }
  const Key = { PK: `PROJECT#${projectId}`, SK: 'META' };
  const opt = (o: Record<string, unknown>) => (Object.keys(o).length ? o : undefined);
  if (!deltas || (deltas.total === 0 && deltas.done === 0)) {
    return { ConditionCheck: { TableName: tables.projects, Key, ConditionExpression: condition, ExpressionAttributeNames: opt(names) as Record<string, string>, ExpressionAttributeValues: opt(values) } };
  }
  let set = '';
  if (completed === 'reopen') {
    Object.assign(names, { '#co': 'completedOn', '#ver': 'version', '#up': 'updatedAt' }); Object.assign(values, { ':nul': null, ':zero': 0, ':one': 1, ':now': nowIso() });
    set = 'SET #co = :nul, #up = :now, #ver = if_not_exists(#ver, :zero) + :one ';
  }
  return {
    Update: {
      TableName: tables.projects, Key, UpdateExpression: `${set}ADD #t :t, #dn :d`, ConditionExpression: condition,
      ExpressionAttributeNames: { ...names, '#t': 'taskCount', '#dn': 'doneTaskCount' }, ExpressionAttributeValues: { ...values, ':t': deltas.total, ':d': deltas.done },
    },
  };
}
const GUARD_MSG = 'Project is archived, being deleted or was just completed';

function reopening(project: PortfolioProject, agreed: boolean | undefined, mayReopen: boolean): 'refuse' | 'reopen' {
  if (!project.completedOn) return 'refuse';
  if (!mayReopen) throw conflict('This project is completed. Ask someone who can edit projects to reopen it first.');
  if (!agreed) throw new HttpError('project_completed', `"${project.title}" is completed. Reopen it to do this.`);
  return 'reopen';
}
const reopenedEvent = (project: PortfolioProject, actorId: string): TxItem =>
  eventItem({ entityType: 'project', entityId: project.id, actorId, type: 'updated', changes: [{ field: 'completedOn', from: project.completedOn, to: null }] });

export async function assertTaskReferences(input: { phaseId?: string | null; assigneeIds?: string[] }): Promise<void> {
  if (input.phaseId) await requireColumn(input.phaseId).catch(() => { throw notFound('phase'); });
  if (input.assigneeIds?.length) {
    const unique = [...new Set(input.assigneeIds)];
    if ((await userRepo.getMany(unique)).length !== unique.length) throw notFound('assignee');
  }
}

async function assertDependencies(taskId: string | null, projectId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  if (taskId && ids.includes(taskId)) throw badRequest('A task cannot depend on itself');
  const found = await projectTaskRepo.getMany([...new Set(ids)]);
  if (found.length !== new Set(ids).size || found.some((t) => t.projectId !== projectId)) throw notFound('dependency');
  if (!taskId) return;
  const seen = new Set<string>(); let next = found;
  while (next.length) {
    if (next.some((t) => t.dependsOn.includes(taskId))) throw badRequest('Those dependencies would form a loop');
    const more = [...new Set(next.flatMap((t) => t.dependsOn))].filter((id) => !seen.has(id));
    for (const id of more) seen.add(id);
    next = more.length ? await projectTaskRepo.getMany(more) : [];
  }
}

async function assertParent(projectId: string, parentId: string): Promise<void> {
  const parent = await projectTaskRepo.get(parentId);
  if (!parent || parent.projectId !== projectId) throw notFound('parent task');
  if (parent.parentId) throw badRequest('A subtask cannot have subtasks of its own');
}

export async function deleteTaskTree(task: ProjectTask, actorId: string): Promise<void> {
  if (!task.parentId) {
    for (const done of [false, true]) {
      let cursor: string | undefined;
      const children: ProjectTask[] = [];
      do {
        const page = await projectTaskRepo.query({ index: 'GSI4', pk: taskIndexPk.project(task.projectId, done), limit: 100, cursor, filter: (t) => t.parentId === task.id });
        children.push(...page.items); cursor = page.nextCursor;
      } while (cursor);
      for (const c of children) await deleteTask(c, actorId);
    }
  }
  await deleteTask(task, actorId);
}

export async function createTask(input: CreateProjectTaskInput, actorId: string, mayReopen = true): Promise<ProjectTask> {
  const project = await requireLiveProject(input.projectId);
  if (project.isArchived) throw conflict('Project is archived; unarchive it before adding tasks');
  const completed = reopening(project, input.reopenProject, mayReopen);
  assertDateRange(input.startDate, input.dueDate);
  await assertTaskReferences(input);
  if (input.parentId) await assertParent(input.projectId, input.parentId);
  await assertDependencies(null, input.projectId, input.dependsOn);
  const now = nowIso();
  const done = input.done ?? false;
  const task: ProjectTask = {
    id: newId(), projectId: input.projectId, phaseId: input.phaseId, groupId: input.groupId, subject: input.subject, done, doneAt: done ? now : null,
    startDate: input.startDate, dueDate: input.dueDate, assigneeIds: [...new Set(input.assigneeIds)], priority: input.priority, notesCount: 0, version: 0,
    description: input.description, milestone: input.milestone, parentId: input.parentId, dependsOn: [...new Set(input.dependsOn)],
    createdAt: now, updatedAt: now, createdBy: actorId, deletedAt: null,
  };
  const items = [
    projectTaskRepo.buildPut(task), ...task.assigneeIds.map((u) => linkPut(task, u)),
    projectGuard(task.projectId, { total: 1, done: done ? 1 : 0 }, false, completed),
    eventItem({ entityType: 'project_task', entityId: task.id, actorId, type: 'created', meta: { projectId: task.projectId, subject: task.subject } }),
    ...(completed === 'reopen' ? [reopenedEvent(project, actorId)] : []),
  ];
  assertTxSize(items);
  await transactRetrying(items, (idx) => (idx === 1 + task.assigneeIds.length ? conflict(GUARD_MSG) : undefined));
  return task;
}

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
  const { version, reopenProject, ...patch } = input;
  const next0 = { ...existing, ...patch };
  assertDateRange(next0.startDate, next0.dueDate);
  await assertTaskReferences({ phaseId: patch.phaseId, assigneeIds: patch.assigneeIds });
  // Only newly added ones are checked, so a task that lists a since-deleted dependency stays editable.
  if (patch.dependsOn) await assertDependencies(existing.id, existing.projectId, patch.dependsOn.filter((d) => !existing.dependsOn.includes(d)));
  const fields: Record<string, unknown> = { ...patch };
  if (patch.dependsOn) fields.dependsOn = [...new Set(patch.dependsOn)];
  if (patch.assigneeIds) fields.assigneeIds = [...new Set(patch.assigneeIds)];
  if (patch.done !== undefined) fields.doneAt = patch.done ? (existing.done ? existing.doneAt : nowIso()) : null;

  const project = existing.done && patch.done === false ? await requireLiveProject(existing.projectId) : null;
  const completed = project ? reopening(project, reopenProject, true) : 'any';
  const { item, next } = projectTaskRepo.buildUpdate(existing, fields, { expectedVersion: version });
  const plan = planAssigneeLinks(existing, next);
  const links: TxItem[] = [...plan.put.map((u) => linkPut(next, u)), ...plan.remove.map((u) => linkDelete(existing.id, u))];
  const doneDelta = (next.done ? 1 : 0) - (existing.done ? 1 : 0);
  const changes = diffChanges(existing, next, TASK_EVENT_FIELDS);
  const items = [
    item, ...links, projectGuard(existing.projectId, { total: 0, done: doneDelta }, false, completed),
    ...(changes.length ? [eventItem({ entityType: 'project_task', entityId: existing.id, actorId, type: 'updated', changes, meta: { projectId: existing.projectId } })] : []),
    ...(project && completed === 'reopen' ? [reopenedEvent(project, actorId)] : []),
  ];
  assertTxSize(items);
  await transactRetrying(items, (idx) => (idx === 1 + links.length ? conflict(GUARD_MSG) : undefined));
  return next;
}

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
        catch (e) { if (!(e instanceof HttpError && e.status === 409)) throw e;   }
      }
    }
  }
}

export async function beginProjectDelete(p: PortfolioProject): Promise<PortfolioProject> {
  if (p.deleteStartedAt) return p;
  const { item, next } = projectRepo.buildUpdate(p, { deleteStartedAt: nowIso() }, { condition: { expr: PROJECT_LIVE.expr, values: PROJECT_LIVE.values } });
  try { await transactRetrying([item]); }
  catch (e) {
    if (!(e instanceof HttpError && e.status === 409)) throw e;

    const fresh = await projectRepo.get(p.id);
    if (!fresh) throw notFound('project');
    if (fresh.deleteStartedAt) return fresh;
    throw e;
  }
  return next;
}

function finalizeProjectDeleteItem(p: PortfolioProject): TxItem {
  const item = projectRepo.buildSoftDelete(p);
  const u = item.Update!;
  u.ConditionExpression += ' AND (attribute_not_exists(#d) OR #d = :nul) AND attribute_exists(#ds) AND #ds <> :nul';
  u.ExpressionAttributeNames = { ...u.ExpressionAttributeNames, '#ds': 'deleteStartedAt' };
  u.ExpressionAttributeValues = { ...u.ExpressionAttributeValues, ':nul': null };
  return item;
}

export async function deleteProject(p: PortfolioProject, actorId: string, cascade: CascadeOpts = {}): Promise<void> {
  await beginProjectDelete(p);
  await deleteTasksOfProject(p.id, actorId, cascade);
  const current = await projectRepo.get(p.id);
  if (!current || !current.deleteStartedAt) throw notFound('project');
  await transactRetrying(
    [finalizeProjectDeleteItem(current), eventItem({ entityType: 'project', entityId: current.id, actorId, type: 'deleted', meta: { title: current.title } })],
    (idx) => (idx === 0 ? notFound('project') : undefined),
  );
}

const MAX_FILL_ROUNDS = 20;

async function withLiveParents(tasks: ProjectTask[]): Promise<ProjectTask[]> {
  if (!tasks.length) return tasks;
  const live = new Set((await projectRepo.getMany(tasks.map((t) => t.projectId))).filter((p) => !p.isArchived && !p.deleteStartedAt).map((p) => p.id));
  return tasks.filter((t) => live.has(t.projectId));
}

export interface TaskFilters {
  status: 'open' | 'done' | 'all'; priority?: string; assigneeId?: string; projectId?: string; phaseId?: string; dueFrom?: string; dueTo?: string;
}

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
