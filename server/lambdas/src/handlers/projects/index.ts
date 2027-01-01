import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { ARCHIVED_PK, boardColumnRepo, projectColumnPk, projectCommentRepo, projectRepo, searchPk } from '../../shared/db/repos';
import { eventItem, diffChanges } from '../../shared/db/tx';
import { newId, nowIso, normalize, searchPrefix } from '../../shared/db/util';
import { rankBetween } from '../../shared/db/rank';
import { pagedQuery } from '../../shared/db/repository';
import { tables } from '../../shared/db/client';
import { pageLimit, slicePage } from '../../shared/http/list';
import { badRequest, conflict, forbidden, notFound } from '../../shared/http/errors';
import {
  ArchiveProjectInput, UnarchiveProjectInput, BoardColumn, CreateColumnInput, CreateProjectCommentInput, CreateProjectInput, MoveProjectInput, PortfolioProject, ProjectComment, UpdateColumnInput,
  UpdateProjectInput, type CredentialEntry,
} from '../../shared/types/project-board';
import { decryptSecret, encryptSecret } from '../../shared/services';
import { z } from 'zod';
import { appendRank, assertDateRange, assertDealsExist, assertMembersExist, computeProgress, PROJECT_LIVE, rankBefore, requireColumn, requireLiveProject, transactRetrying as transact } from '../../shared/domain/projects';
import { createTask, deleteProject, deleteTaskTree, getTask, listTasks, updateTask } from '../../shared/domain/project-tasks';
import { arrangeProjects } from '../../shared/domain/project-list';
import { addTaskNote, editTaskNote, listTaskNotes, removeTaskNote } from '../../shared/domain/task-notes';
import { CreateProjectTaskInput, SetTaskDoneInput, TaskNoteInput, UpdateProjectTaskInput } from '../../shared/types/project-task';
import { CalendarDate } from '../../shared/types/project-board';
import { Id } from '../../shared/types/primitives';

const router = createRouter();
const LIVE = { expr: PROJECT_LIVE.expr, values: PROJECT_LIVE.values };
// Checked again as the change is written, since adding a task does not change the project's version.
const NO_OPEN_TASKS = { expr: `${PROJECT_LIVE.expr} AND (attribute_not_exists(taskCount) OR taskCount = doneTaskCount)`, values: PROJECT_LIVE.values };
const MAX_ID_LENGTH = 64;
const idParam = (req: { params: Record<string, string | undefined> }, what: string): string => {
  const id = req.params.id!;
  if (id.length > MAX_ID_LENGTH) throw notFound(what);
  return id;
};

const toPublic = (p: PortfolioProject) => ({ ...p, credentials: p.credentials.map(({ secretCipher: _s, ...c }) => { void _s; return c; }) });
const columnsSorted = async () => (await boardColumnRepo.all('CONFIG#BOARDCOL')).sort((a, b) => a.rank.localeCompare(b.rank));

const notDeleting = (p: PortfolioProject) => !p.deleteStartedAt;
const cardsPage = (columnId: string, limit: number, cursor?: string, includeDeleting = false) =>
  projectRepo.query({ index: 'GSI4', pk: projectColumnPk(columnId), limit, cursor, ...(includeDeleting ? {} : { filter: notDeleting }) });

const BOARD = { id: 'default', name: 'Projects' };
type Column = { id: string; name: string; color: string };
const present = (p: PortfolioProject, cols: Map<string, Column>) => {
  const c = cols.get(p.columnId);
  return { ...toPublic(p), progress: computeProgress(p), board: BOARD, phase: c ? { id: c.id, name: c.name, color: c.color } : null };
};
async function presentAll(ps: PortfolioProject[]) {
  const cols = new Map((await columnsSorted()).map((c) => [c.id, c]));
  return ps.map((p) => present(p, cols));
}
const PROJECT_EVENT_FIELDS = ['title', 'summary', 'clientName', 'liveUrl', 'repoUrl', 'completedOn', 'techStack', 'tags', 'startDate', 'endDate', 'linkedDealIds', 'progressSource', 'memberIds', 'coverFileId'] as const;

async function buildCredentials(input: { id?: string; label: string; username: string | null; notes: string | null; secret?: string }[] | undefined, existing: CredentialEntry[] = []): Promise<CredentialEntry[]> {
  const byId = new Map(existing.map((c) => [c.id, c]));
  return Promise.all((input ?? []).map(async (c) => {
    const prev = c.id ? byId.get(c.id) : undefined;
    if (!prev && !c.secret) throw badRequest(`Credential "${c.label}" needs a secret`);
    return { id: prev?.id ?? newId(), label: c.label, username: c.username, notes: c.notes, secretCipher: c.secret ? await encryptSecret(c.secret) : prev!.secretCipher };
  }));
}
const withIds = <T extends { id?: string }>(xs: T[] | undefined) => (xs ?? []).map((x) => ({ ...x, id: x.id ?? newId() })) as (Omit<T, 'id'> & { id: string })[];

router.get('/project-board', withAuth('projects:read', NoBody, async (req) => {
  const limit = pageLimit(req.query, 25);
  const only = req.query.columnId;
  const columns = (await columnsSorted()).filter((c) => !only || c.id === only);
  return { columns: await Promise.all(columns.map(async (c) => {
    const page = await cardsPage(c.id, limit);
    const cols = new Map([[c.id, c]]);
    return { ...c, cards: page.items.map((p) => present(p, cols)), nextCursor: page.nextCursor ?? null };
  })) };
}));
router.get('/project-columns/{id}/projects', withAuth('projects:read', NoBody, async (req) => {
  const col = await requireColumn(idParam(req, 'column'));
  const page = await cardsPage(col.id, pageLimit(req.query, 25), req.query.cursor);
  return { items: page.items.map((p) => present(p, new Map([[col.id, col]]))), nextCursor: page.nextCursor ?? null };
}));

router.post('/project-columns', withAuth('projects:create', CreateColumnInput, async (req, body) => {
  const cols = await columnsSorted();
  const idx = body.beforeId ? cols.findIndex((c) => c.id === body.beforeId) : -1;
  if (body.beforeId && idx < 0) throw notFound('column');
  const rank = idx >= 0 ? rankBetween(cols[idx - 1]?.rank ?? null, cols[idx]!.rank) : rankBetween(cols.at(-1)?.rank ?? null, null);
  const now = nowIso();
  return boardColumnRepo.create(BoardColumn.parse({ id: newId(), name: body.name, color: body.color, rank, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}, { status: 201 }));
router.patch('/project-columns/{id}', withAuth('projects:update', UpdateColumnInput, async (req, body) => {
  await boardColumnRepo.require(idParam(req, 'column'), 'column');
  return boardColumnRepo.update(idParam(req, 'column'), body);
}));
router.delete('/project-columns/{id}', withAuth('projects:delete', NoBody, async (req) => {
  const col = await boardColumnRepo.require(idParam(req, 'column'), 'column');
  if ((await cardsPage(col.id, 1, undefined, true)).items.length) throw conflict('Move or delete the cards in this column first');
  await transact([boardColumnRepo.buildSoftDelete(col)]);
  return { ok: true };
}));

async function listProjects(req: { query: Record<string, string> }, archived: boolean) {
  const limit = pageLimit(req.query);
  const { cursor, q, columnId, dealId, tag } = req.query;
  if (columnId && columnId.length > MAX_ID_LENGTH) return { items: [], nextCursor: null };
  const match = (p: PortfolioProject) => notDeleting(p) && p.isArchived === archived && (!dealId || p.linkedDealIds.includes(dealId)) && (!tag || p.tags.includes(tag)) && (!columnId || p.columnId === columnId);
  let page;
  if (q && q.trim().length >= 2) page = await projectRepo.query({ index: 'GSI5', pk: searchPk('PROJECT', q), skBegins: searchPrefix(q), limit, cursor, filter: match });
  else if (archived) page = await projectRepo.query({ index: 'GSI4', pk: ARCHIVED_PK, forward: false, limit, cursor, filter: match });
  else if (columnId) page = await projectRepo.query({ index: 'GSI4', pk: projectColumnPk(columnId), limit, cursor, filter: match });
  else page = await projectRepo.query({ index: 'GSI2', pk: 'TYPE#PROJECT', forward: false, limit, cursor, filter: match });
  return { items: await presentAll(page.items), nextCursor: page.nextCursor ?? null };
}
// `sort` asks for the list view: every column can be sorted and filtered there, so the order is made here before the page is cut.
router.get('/projects', withAuth('projects:read', NoBody, async (req) => {
  if (!req.query.sort) return listProjects(req, false);
  const [all, columns] = await Promise.all([projectRepo.all('TYPE#PROJECT', { index: 'GSI2', filter: (p) => notDeleting(p) && !p.isArchived }), columnsSorted()]);
  const cols = new Map(columns.map((c) => [c.id, c]));
  const page = slicePage(await arrangeProjects(all, req.query, (id) => cols.get(id)?.name ?? '', BOARD.name), req.query);
  return { ...page, items: page.items.map((p) => present(p, cols)) };
}));

router.get('/projects/archived', withAuth('projects:read', NoBody, (req) => listProjects(req, true)));

router.post('/projects', withAuth('projects:create', CreateProjectInput, async (req, body) => {
  await requireColumn(body.columnId);
  if (body.credentials?.length && !req.can('projects:credentials')) throw forbidden('You cannot store credentials');
  assertDateRange(body.startDate, body.endDate);
  await assertDealsExist(body.linkedDealIds);
  await assertMembersExist(body.memberIds ?? []);
  const rank = await appendRank(body.columnId);
  const now = nowIso();
  const project = PortfolioProject.parse({
    id: newId(), columnId: body.columnId, rank, title: body.title, summary: body.summary ?? '', descriptionHtml: body.descriptionHtml ?? '',
    clientName: body.clientName ?? null, liveUrl: body.liveUrl ?? null, repoUrl: body.repoUrl ?? null, completedOn: body.completedOn ?? null,
    techStack: body.techStack ?? [], tags: body.tags ?? [], looms: withIds(body.looms), links: withIds(body.links), credentials: await buildCredentials(body.credentials),
    checklist: withIds(body.checklist), taskGroups: withIds(body.taskGroups), attachmentFileIds: body.attachmentFileIds ?? [], coverFileId: body.coverFileId ?? null, memberIds: body.memberIds ?? [],
    startDate: body.startDate ?? null, endDate: body.endDate ?? null, linkedDealIds: [...new Set(body.linkedDealIds ?? [])], progressSource: body.progressSource ?? 'tasks',
    taskCount: 0, doneTaskCount: 0, archivedAt: null,
    isArchived: false, version: 0, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  });
  await transact([projectRepo.buildPut(project), eventItem({ entityType: 'project', entityId: project.id, actorId: req.ctx.userId, type: 'created', meta: { title: project.title } })]);
  return (await presentAll([project]))[0];
}, { status: 201 }));

router.get('/projects/{id}', withAuth('projects:read', NoBody, async (req) => (await presentAll([await requireLiveProject(idParam(req, 'project'))]))[0]));

router.patch('/projects/{id}', withAuth('projects:update', UpdateProjectInput, async (req, body) => {
  const existing = await requireLiveProject(idParam(req, 'project'));
  const { version, credentials, looms, links, checklist, taskGroups, ...rest } = body;
  const patch: Record<string, unknown> = { ...rest };
  if (looms) patch.looms = withIds(looms);
  if (links) patch.links = withIds(links);
  if (checklist) patch.checklist = withIds(checklist);
  if (taskGroups) patch.taskGroups = withIds(taskGroups);
  if (rest.linkedDealIds) { patch.linkedDealIds = [...new Set(rest.linkedDealIds)]; await assertDealsExist(rest.linkedDealIds); }
  // Only newly added members are checked, so a project that already lists a removed user stays editable.
  if (rest.memberIds) await assertMembersExist(rest.memberIds.filter((m) => !existing.memberIds.includes(m)));
  assertDateRange(rest.startDate !== undefined ? rest.startDate : existing.startDate, rest.endDate !== undefined ? rest.endDate : existing.endDate);
  if (credentials) {
    if (!req.can('projects:credentials')) throw forbidden('You cannot change credentials');
    patch.credentials = await buildCredentials(credentials, existing.credentials);
  }
  const completing = !!rest.completedOn && !existing.completedOn;
  const openTasks = existing.taskCount - existing.doneTaskCount;
  if (completing && openTasks > 0) throw conflict(`This project has ${openTasks} pending ${openTasks === 1 ? 'task' : 'tasks'}. Finish or delete ${openTasks === 1 ? 'it' : 'them'} before completing the project.`);
  const { item, next } = projectRepo.buildUpdate(existing, patch, { expectedVersion: version, condition: completing ? NO_OPEN_TASKS : LIVE });
  const changes = diffChanges(existing, next, PROJECT_EVENT_FIELDS);
  await transact([item, ...(changes.length ? [eventItem({ entityType: 'project', entityId: existing.id, actorId: req.ctx.userId, type: 'updated', changes })] : [])]);
  return (await presentAll([next]))[0];
}));

router.delete('/projects/{id}', withAuth('projects:delete', NoBody, async (req) => {

  await deleteProject(await projectRepo.require(idParam(req, 'project'), 'project'), req.ctx.userId);
  return { ok: true };
}));

router.post('/projects/{id}/move', withAuth('projects:update', MoveProjectInput, async (req, body) => {
  const p = await requireLiveProject(idParam(req, 'project'));
  if (p.isArchived) throw conflict('Unarchive the project before moving it');
  await requireColumn(body.columnId);
  const rank = body.beforeId ? await rankBefore(body.columnId, body.beforeId, p.id) : await appendRank(body.columnId, p.id);
  const { item, next } = projectRepo.buildUpdate(p, { columnId: body.columnId, rank }, { expectedVersion: body.version, condition: LIVE });
  await transact([item, eventItem({ entityType: 'project', entityId: p.id, actorId: req.ctx.userId, type: 'moved',
    changes: p.columnId === body.columnId ? [] : [{ field: 'columnId', from: p.columnId, to: body.columnId }], meta: { fromColumnId: p.columnId, toColumnId: body.columnId, beforeId: body.beforeId ?? null } })]);
  return (await presentAll([next]))[0];
}));

router.post('/projects/{id}/archive', withAuth('projects:update', ArchiveProjectInput, async (req, body) => {
  const p = await requireLiveProject(idParam(req, 'project'));
  if (p.isArchived) return (await presentAll([p]))[0];
  const { item, next } = projectRepo.buildUpdate(p, { isArchived: true, archivedAt: nowIso() }, { expectedVersion: body.version, condition: LIVE });
  await transact([item, eventItem({ entityType: 'project', entityId: p.id, actorId: req.ctx.userId, type: 'archived', changes: [{ field: 'isArchived', from: false, to: true }], meta: { title: p.title } })]);
  return (await presentAll([next]))[0];
}));
router.post('/projects/{id}/unarchive', withAuth('projects:update', UnarchiveProjectInput, async (req, body) => {
  const p = await requireLiveProject(idParam(req, 'project'));
  if (!p.isArchived) return (await presentAll([p]))[0];
  const columnId = body.columnId ?? p.columnId;
  if (!(await boardColumnRepo.get(columnId))) {
    if (body.columnId) throw notFound('column');
    throw conflict('The original column no longer exists; pass a columnId to restore the project into');
  }
  const rank = await appendRank(columnId, p.id);
  const { item, next } = projectRepo.buildUpdate(p, { isArchived: false, archivedAt: null, columnId, rank }, { expectedVersion: body.version, condition: LIVE });
  await transact([item, eventItem({ entityType: 'project', entityId: p.id, actorId: req.ctx.userId, type: 'unarchived', changes: [{ field: 'isArchived', from: true, to: false }], meta: { title: p.title, columnId } })]);
  return (await presentAll([next]))[0];
}));

router.get('/projects/{id}/comments', withAuth('projects:read', NoBody, async (req) => {
  await requireLiveProject(idParam(req, 'project'));
  return pagedQuery({ pk: `PROJECT#${req.params.id}`, skBegins: 'COMMENT#', limit: pageLimit(req.query), cursor: req.query.cursor, forward: req.query.sort !== 'desc' }, (r) => ProjectComment.parse(r), tables.projects);
}));
router.post('/projects/{id}/comments', withAuth('projects:update', CreateProjectCommentInput, async (req, body) => {
  await requireLiveProject(idParam(req, 'project'));
  return projectCommentRepo.create({ id: newId(), projectId: req.params.id!, authorId: req.ctx.userId, content: body.content, createdAt: nowIso() });
}, { status: 201 }));

router.post('/projects/{id}/credentials/{credId}/reveal', withAuth('projects:credentials', z.unknown(), async (req) => {
  const p = await requireLiveProject(idParam(req, 'project'));
  const cred = p.credentials.find((c) => c.id === req.params.credId);
  if (!cred) throw notFound('credential');
  await transact([eventItem({ entityType: 'project', entityId: p.id, actorId: req.ctx.userId, type: 'credential_revealed', meta: { credentialId: cred.id, label: cred.label } })]);
  return { id: cred.id, label: cred.label, username: cred.username, secret: await decryptSecret(cred.secretCipher) };
}));

const TaskQuery = z.object({
  status: z.enum(['open', 'done', 'all']).default('open'), priority: z.enum(['low', 'medium', 'high']).optional(),
  assigneeId: Id.optional(), projectId: Id.optional(), phaseId: Id.optional(), dueFrom: CalendarDate.optional(), dueTo: CalendarDate.optional(),
});
router.get('/project-tasks', withAuth('projects:read', NoBody, async (req) => {
  const q = { ...req.query }; if (q.assigneeId === 'me') q.assigneeId = req.ctx.userId;
  const parsed = TaskQuery.safeParse(q);
  if (!parsed.success) throw badRequest(`Invalid filter: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  const f = parsed.data;
  if (f.dueFrom && f.dueTo && f.dueFrom > f.dueTo) throw badRequest('dueFrom must not be after dueTo');
  if (f.projectId && (await requireLiveProject(f.projectId)).isArchived) throw conflict('Project is archived; unarchive it to access its tasks');
  const page = await listTasks(f, pageLimit(req.query), req.query.cursor);
  return { items: page.items, nextCursor: page.nextCursor ?? null };
}));
router.post('/project-tasks', withAuth('projects:create', CreateProjectTaskInput, (req, body) => createTask(body, req.ctx.userId, req.can('projects:update')), { status: 201 }));
router.get('/project-tasks/{id}', withAuth('projects:read', NoBody, (req) => getTask(idParam(req, 'task'))));
router.patch('/project-tasks/{id}', withAuth('projects:update', UpdateProjectTaskInput, async (req, body) => updateTask(await getTask(idParam(req, 'task')), body, req.ctx.userId)));
router.delete('/project-tasks/{id}', withAuth('projects:delete', NoBody, async (req) => { await deleteTaskTree(await getTask(idParam(req, 'task')), req.ctx.userId); return { ok: true }; }));
router.post('/project-tasks/{id}/done', withAuth('projects:update', SetTaskDoneInput, async (req, body) => {
  const t = await getTask(idParam(req, 'task'));
  return t.done ? t : updateTask(t, { done: true, version: body.version }, req.ctx.userId);
}));
router.post('/project-tasks/{id}/undone', withAuth('projects:update', SetTaskDoneInput, async (req, body) => {
  const t = await getTask(idParam(req, 'task'));
  return !t.done ? t : updateTask(t, { done: false, version: body.version, reopenProject: body.reopenProject }, req.ctx.userId);
}));

router.get('/project-tasks/{id}/notes', withAuth('projects:read', NoBody, async (req) => listTaskNotes(await getTask(idParam(req, 'task')), pageLimit(req.query, 100), req.query.cursor)));
router.post('/project-tasks/{id}/notes', withAuth('projects:update', TaskNoteInput, async (req, body) => addTaskNote(await getTask(idParam(req, 'task')), body.content, req.ctx.userId), { status: 201 }));
router.patch('/project-tasks/{id}/notes/{noteId}', withAuth('projects:update', TaskNoteInput, async (req, body) =>
  editTaskNote(await getTask(idParam(req, 'task')), req.params.noteId!, body.content, { userId: req.ctx.userId, moderator: req.can('projects:delete') })));
router.delete('/project-tasks/{id}/notes/{noteId}', withAuth('projects:update', NoBody, async (req) => {
  await removeTaskNote(await getTask(idParam(req, 'task')), req.params.noteId!, { userId: req.ctx.userId, moderator: req.can('projects:delete') });
  return { ok: true };
}));

export const handler = router.handle;
