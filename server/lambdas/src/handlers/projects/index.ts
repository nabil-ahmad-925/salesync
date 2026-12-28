import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { boardColumnRepo, projectCommentRepo, projectRepo } from '../../shared/db/repos';
import { eventItem, transact } from '../../shared/db/tx';
import { newId, nowIso } from '../../shared/db/util';
import { rankBetween } from '../../shared/db/rank';
import { pagedQuery } from '../../shared/db/repository';
import { tables } from '../../shared/db/client';
import { pageLimit } from '../../shared/http/list';
import { badRequest, conflict, forbidden, notFound } from '../../shared/http/errors';
import {
  BoardColumn, CreateColumnInput, CreateProjectCommentInput, CreateProjectInput, MoveProjectInput, PortfolioProject, ProjectComment, UpdateColumnInput,
  UpdateProjectInput, type CredentialEntry,
} from '../../shared/types/project-board';
import { decryptSecret, encryptSecret } from '../../shared/services';
import { z } from 'zod';

const router = createRouter();

                                          
const toPublic = (p: PortfolioProject) => ({ ...p, credentials: p.credentials.map(({ secretCipher: _s, ...c }) => { void _s; return c; }) });
const columnsSorted = async () => (await boardColumnRepo.all('CONFIG#BOARDCOL')).sort((a, b) => a.rank.localeCompare(b.rank));
const cards = (columnId: string, cursor?: string) => projectRepo.query({ index: 'GSI4', pk: `PROJECT#COL#${columnId}`, limit: 100, cursor });

async function buildCredentials(input: { id?: string; label: string; username: string | null; notes: string | null; secret?: string }[] | undefined, existing: CredentialEntry[] = []): Promise<CredentialEntry[]> {
  const byId = new Map(existing.map((c) => [c.id, c]));
  return Promise.all((input ?? []).map(async (c) => {
    const prev = c.id ? byId.get(c.id) : undefined;
    if (!prev && !c.secret) throw badRequest(`Credential "${c.label}" needs a secret`);
    return { id: prev?.id ?? newId(), label: c.label, username: c.username, notes: c.notes, secretCipher: c.secret ? await encryptSecret(c.secret) : prev!.secretCipher };
  }));
}
const withIds = <T extends { id?: string }>(xs: T[] | undefined) => (xs ?? []).map((x) => ({ ...x, id: x.id ?? newId() })) as (Omit<T, 'id'> & { id: string })[];

router.get('/project-board', withAuth('projects:read', NoBody, async () => {
  const columns = await columnsSorted();
  return { columns: await Promise.all(columns.map(async (c) => ({ ...c, cards: (await cards(c.id)).items.map(toPublic) }))) };
}));

router.post('/project-columns', withAuth('projects:write', CreateColumnInput, async (req, body) => {
  const cols = await columnsSorted();
  const idx = body.beforeId ? cols.findIndex((c) => c.id === body.beforeId) : -1;
  if (body.beforeId && idx < 0) throw notFound('column');
  const rank = idx >= 0 ? rankBetween(cols[idx - 1]?.rank ?? null, cols[idx]!.rank) : rankBetween(cols.at(-1)?.rank ?? null, null);
  const now = nowIso();
  return boardColumnRepo.create(BoardColumn.parse({ id: newId(), name: body.name, color: body.color, rank, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}, { status: 201 }));
router.patch('/project-columns/{id}', withAuth('projects:write', UpdateColumnInput, async (req, body) => {
  await boardColumnRepo.require(req.params.id!, 'column');
  return boardColumnRepo.update(req.params.id!, body);
}));
router.delete('/project-columns/{id}', withAuth('projects:delete', NoBody, async (req) => {
  const col = await boardColumnRepo.require(req.params.id!, 'column');
  if ((await cards(col.id)).items.length) throw conflict('Move or delete the cards in this column first');
  await transact([boardColumnRepo.buildSoftDelete(col)]);
  return { ok: true };
}));

router.post('/projects', withAuth('projects:write', CreateProjectInput, async (req, body) => {
  await boardColumnRepo.require(body.columnId, 'column');
  if (body.credentials?.length && !req.can('projects:credentials')) throw forbidden('You cannot store credentials');
  const last = (await cards(body.columnId)).items.at(-1);
  const now = nowIso();
  const project = PortfolioProject.parse({
    id: newId(), columnId: body.columnId, rank: rankBetween(last?.rank ?? null, null), title: body.title, summary: body.summary ?? '', descriptionHtml: body.descriptionHtml ?? '',
    clientName: body.clientName ?? null, liveUrl: body.liveUrl ?? null, repoUrl: body.repoUrl ?? null, completedOn: body.completedOn ?? null,
    techStack: body.techStack ?? [], tags: body.tags ?? [], looms: withIds(body.looms), links: withIds(body.links), credentials: await buildCredentials(body.credentials),
    checklist: withIds(body.checklist), attachmentFileIds: body.attachmentFileIds ?? [], coverFileId: body.coverFileId ?? null, memberIds: body.memberIds ?? [],
    isArchived: false, version: 0, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  });
  await transact([projectRepo.buildPut(project), eventItem({ entityType: 'project', entityId: project.id, actorId: req.ctx.userId, type: 'created', meta: { title: project.title } })]);
  return toPublic(project);
}, { status: 201 }));

router.get('/projects/{id}', withAuth('projects:read', NoBody, async (req) => toPublic(await projectRepo.require(req.params.id!, 'project'))));

router.patch('/projects/{id}', withAuth('projects:write', UpdateProjectInput, async (req, body) => {
  const existing = await projectRepo.require(req.params.id!, 'project');
  const { version, credentials, looms, links, checklist, ...rest } = body;
  const patch: Record<string, unknown> = { ...rest };
  if (looms) patch.looms = withIds(looms);
  if (links) patch.links = withIds(links);
  if (checklist) patch.checklist = withIds(checklist);
  if (credentials) {
    if (!req.can('projects:credentials')) throw forbidden('You cannot change credentials');
    patch.credentials = await buildCredentials(credentials, existing.credentials);
  }
  const { item, next } = projectRepo.buildUpdate(existing, patch, { expectedVersion: version });
  await transact([item]);
  return toPublic(next);
}));

router.delete('/projects/{id}', withAuth('projects:delete', NoBody, async (req) => {
  const p = await projectRepo.require(req.params.id!, 'project');
  await transact([projectRepo.buildSoftDelete(p), eventItem({ entityType: 'project', entityId: p.id, actorId: req.ctx.userId, type: 'deleted', meta: { title: p.title } })]);
  return { ok: true };
}));

                                                                                         
router.post('/projects/{id}/move', withAuth('projects:write', MoveProjectInput, async (req, body) => {
  const p = await projectRepo.require(req.params.id!, 'project');
  await boardColumnRepo.require(body.columnId, 'column');
  const siblings = (await cards(body.columnId)).items.filter((c) => c.id !== p.id);
  const idx = body.beforeId ? siblings.findIndex((c) => c.id === body.beforeId) : -1;
  if (body.beforeId && idx < 0) throw badRequest('beforeId is not in that column');
  const rank = idx >= 0 ? rankBetween(siblings[idx - 1]?.rank ?? null, siblings[idx]!.rank) : rankBetween(siblings.at(-1)?.rank ?? null, null);
  const { item, next } = projectRepo.buildUpdate(p, { columnId: body.columnId, rank }, { expectedVersion: body.version });
  await transact([item]);
  return toPublic(next);
}));

router.get('/projects/{id}/comments', withAuth('projects:read', NoBody, async (req) =>
  pagedQuery({ pk: `PROJECT#${req.params.id}`, skBegins: 'COMMENT#', limit: pageLimit(req.query), cursor: req.query.cursor }, (r) => ProjectComment.parse(r), tables.projects)));
router.post('/projects/{id}/comments', withAuth('projects:write', CreateProjectCommentInput, async (req, body) => {
  await projectRepo.require(req.params.id!, 'project');
  return projectCommentRepo.create({ id: newId(), projectId: req.params.id!, authorId: req.ctx.userId, content: body.content, createdAt: nowIso() });
}, { status: 201 }));

                                                                                                                 
router.post('/projects/{id}/credentials/{credId}/reveal', withAuth('projects:credentials', z.unknown(), async (req) => {
  const p = await projectRepo.require(req.params.id!, 'project');
  const cred = p.credentials.find((c) => c.id === req.params.credId);
  if (!cred) throw notFound('credential');
  await transact([eventItem({ entityType: 'project', entityId: p.id, actorId: req.ctx.userId, type: 'credential_revealed', meta: { credentialId: cred.id, label: cred.label } })]);
  return { id: cred.id, label: cred.label, username: cred.username, secret: await decryptSecret(cred.secretCipher) };
}));

export const handler = router.handle;
