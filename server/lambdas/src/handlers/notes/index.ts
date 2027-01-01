import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { canvasRepo, contactRepo, dealRepo, fileRepo, leadRepo, noteCommentRepo, noteRepo, orgRepo, projectRepo } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { eventItem, transact, type TxItem } from '../../shared/db/tx';
import { listChildIds, relPuts, syncRelations, type Parent } from '../../shared/db/relations';
import { newId, nowIso } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { assertCanDelete, assertCanModify } from '../../shared/http/permissions';
import { forbidden, badRequest, duplicate, notFound } from '../../shared/http/errors';
import { requireTenantId } from '../../shared/db/tenant-context';
import { CreateCommentInput, CreateNoteInput, NoteComment, UpdateNoteInput, Note } from '../../shared/types/note';
import { FileRecord, RegisterFileInput, UploadUrlInput } from '../../shared/types/file';
import { Id, type RecordLinks } from '../../shared/types/primitives';
import { deleteObject, presignDownload, presignUpload } from '../../shared/services';
import { stripHtml } from '../../shared/integrations/mime';
import { pagedQuery } from '../../shared/db/repository';
import type { Permission } from '../../shared/types/permissions';
import { CrmEvent } from '../../shared/types/event';

const router = createRouter();

export const linkParents = (l: RecordLinks): Parent[] => [
  ...l.contactIds.map((id) => ({ type: 'CONTACT' as const, id })), ...l.organizationIds.map((id) => ({ type: 'ORG' as const, id })),
  ...l.leadIds.map((id) => ({ type: 'LEAD' as const, id })), ...l.dealIds.map((id) => ({ type: 'DEAL' as const, id })),
];
const ENTITY_NAME = { CONTACT: 'contact', ORG: 'organization', LEAD: 'lead', DEAL: 'deal' } as const;
const parentQuery = (q: Record<string, string>): Parent | null =>
  q.dealId ? { type: 'DEAL', id: q.dealId } : q.leadId ? { type: 'LEAD', id: q.leadId } : q.contactId ? { type: 'CONTACT', id: q.contactId } : q.organizationId ? { type: 'ORG', id: q.organizationId } : null;

// Record ids are 26 characters (or a 36-character user id). Anything else cannot exist, so answer 404 without touching the database
// (a huge id would otherwise overflow a DynamoDB key and become a 500).
const idParam = (req: { params: Record<string, string | undefined> }, what: string): string => {
  const id = req.params.id!;
  if (!Id.safeParse(id).success) throw notFound(what);
  return id;
};
// Every linked record must exist (and not be deleted); a note or file must not point at nothing.
async function assertLinksExist(l: RecordLinks): Promise<void> {
  const check = async (ids: string[], repo: { getMany(ids: string[]): Promise<unknown[]> }, what: string) => {
    if (ids.length && (await repo.getMany(ids)).length !== new Set(ids).size) throw notFound(what);
  };
  await Promise.all([
    check(l.contactIds, contactRepo, 'contact'), check(l.organizationIds, orgRepo, 'organization'),
    check(l.leadIds, leadRepo, 'lead'), check(l.dealIds, dealRepo, 'deal'),
  ]);
}

router.get('/notes', withAuth('notes:read', NoBody, async (req) => {
  const parent = parentQuery(req.query);
  if (!parent) throw badRequest('Pass dealId, leadId, contactId or organizationId');
  if (!Id.safeParse(parent.id).success) throw badRequest('Invalid record id');
  const ids = await listChildIds(parent, 'NOTE#', { limit: pageLimit(req.query), cursor: req.query.cursor, forward: false });
  const notes = await noteRepo.getMany(ids.items);
                                                          
  return { items: notes.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt)), nextCursor: ids.nextCursor };
}));

router.post('/notes', withAuth('notes:create', CreateNoteInput, async (req, body) => {
  const parents = linkParents(body.links);
  if (!parents.length) throw badRequest('A note must be linked to a contact, organization, lead or deal');
  await assertLinksExist(body.links);
  const now = nowIso();
  const note = Note.parse({
    id: newId(), contentHtml: body.contentHtml, contentText: stripHtml(body.contentHtml).slice(0, 100_000), pinned: body.pinned, links: body.links,
    authorId: req.ctx.userId, createdVia: req.event.headers['x-salesync-via'] === 'api' ? 'api' : 'ui', createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  });
  await transact([
    noteRepo.buildPut(note), ...relPuts(`NOTE#${note.id}`, parents),
    ...parents.map((p) => eventItem({ entityType: ENTITY_NAME[p.type], entityId: p.id, actorId: req.ctx.userId, type: 'note_added', ownerId: req.ctx.userId, meta: { noteId: note.id, mirror: true } })),
  ]);
  return note;
}, { status: 201 }));

router.patch('/notes/{id}', withAuth('notes:update', UpdateNoteInput, async (req, body) => {
  const note = await noteRepo.require(idParam(req, 'note'), 'note');
  assertCanModify(req, 'notes', note.authorId);
  if (body.links) {
    if (!linkParents(body.links).length) throw badRequest('A note must stay linked to a contact, organization, lead or deal');
    await assertLinksExist(body.links);
  }
  const patch: Record<string, unknown> = { ...body };
  if (body.contentHtml) patch.contentText = stripHtml(body.contentHtml).slice(0, 100_000);
  const { item, next } = noteRepo.buildUpdate(note, patch);
  const rel = body.links ? await syncRelations(`NOTE#${note.id}`, linkParents(body.links)) : [];
  await transact([item, ...rel]);
  return next;
}));
router.delete('/notes/{id}', withAuth('notes:read', NoBody, async (req) => {
  const note = await noteRepo.require(idParam(req, 'note'), 'note');
  assertCanDelete(req, 'notes', note.authorId);
  await transact([noteRepo.buildSoftDelete(note), ...(await syncRelations(`NOTE#${note.id}`, []))]);
  return { ok: true };
}));
router.get('/notes/{id}/comments', withAuth('notes:read', NoBody, async (req) => {
  const id = idParam(req, 'note');
  await noteRepo.require(id, 'note');
  return pagedQuery({ pk: `NOTE#${id}`, skBegins: 'COMMENT#', limit: pageLimit(req.query), cursor: req.query.cursor }, (r) => NoteComment.parse(r), tables.notes);
}));
router.post('/notes/{id}/comments', withAuth('notes:create', CreateCommentInput, async (req, body) => {
  const id = idParam(req, 'note');
  await noteRepo.require(id, 'note');
  return noteCommentRepo.create({ id: newId(), noteId: id, authorId: req.ctx.userId, content: body.content, createdAt: nowIso() });
}, { status: 201 }));

                                                          
const safeName = (n: string) => n.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
// Keys are scoped to the tenant so one tenant can never register (and then download or delete) another tenant's object.
const KEY_TAIL = /^[0-9A-Za-z]{26}\/[\w.\- ]{1,120}$/;
router.post('/files/upload-url', withAuth('files:create', UploadUrlInput, async (_req, body) => {
  const s3Key = `files/${requireTenantId()}/${newId()}/${safeName(body.name)}`;
  return { s3Key, uploadUrl: await presignUpload(s3Key, body.mimeType, body.sizeBytes), headers: { 'content-type': body.mimeType } };
}));
router.post('/files', withAuth('files:create', RegisterFileInput, async (req, body) => {
  const prefix = `files/${requireTenantId()}/`;
  if (!body.s3Key.startsWith(prefix) || !KEY_TAIL.test(body.s3Key.slice(prefix.length))) throw badRequest('s3Key must come from /files/upload-url');
  const links = body.links ?? { contactIds: [], organizationIds: [], leadIds: [], dealIds: [] };
  const parents = linkParents(links);
  if (!parents.length && !body.canvasId && !body.projectId) throw badRequest('A file must be linked to a record, a canvas or a project');
  await assertLinksExist(links);
  if (body.canvasId && !(await canvasRepo.get(body.canvasId))) throw notFound('canvas');
  if (body.projectId && !(await projectRepo.get(body.projectId))) throw notFound('project');
  const now = nowIso();
  const file = FileRecord.parse({
    id: newId(), name: body.name, mimeType: body.mimeType, sizeBytes: body.sizeBytes, s3Key: body.s3Key, links, canvasId: body.canvasId ?? null,
    projectId: body.projectId ?? null, uploadedBy: req.ctx.userId, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  });
  // One upload registers once: two records sharing an object would let deleting one remove the other's file.
  const reserveKey: TxItem = { Put: { TableName: tables.files, Item: { PK: `FILEKEY#${file.s3Key}`, SK: 'META', fileId: file.id }, ConditionExpression: 'attribute_not_exists(pk)' } };
  const items: TxItem[] = [fileRepo.buildPut(file), reserveKey, ...relPuts(`FILE#${file.id}`, parents)];
  await transact(items, (i) => (i === 1 ? duplicate('This upload is already registered') : undefined));
  return file;
}, { status: 201 }));
router.get('/files', withAuth('files:read', NoBody, async (req) => {
  const parent = parentQuery(req.query);
  if (!parent) throw badRequest('Pass dealId, leadId, contactId or organizationId');
  if (!Id.safeParse(parent.id).success) throw badRequest('Invalid record id');
  const ids = await listChildIds(parent, 'FILE#', { limit: pageLimit(req.query), cursor: req.query.cursor });
  return { items: await fileRepo.getMany(ids.items), nextCursor: ids.nextCursor };
}));
router.get('/files/{id}/download-url', withAuth('files:read', NoBody, async (req) => {
  const f = await fileRepo.require(idParam(req, 'file'), 'file');
  return { url: await presignDownload(f.s3Key, f.name), name: f.name };
}));
router.delete('/files/{id}', withAuth('files:read', NoBody, async (req) => {
  const f = await fileRepo.require(idParam(req, 'file'), 'file');
  assertCanDelete(req, 'files', f.uploadedBy);
  await transact([fileRepo.buildSoftDelete(f), ...(await syncRelations(`FILE#${f.id}`, []))]);
  await deleteObject(f.s3Key).catch(() => undefined);
  return { ok: true };
}));

                                                             
const HISTORY_AREA = new Map<string, Permission>([
  ['contact', 'contacts:read'], ['organization', 'organizations:read'], ['lead', 'leads:read'], ['deal', 'deals:read'], ['activity', 'activities:read'],
  ['project', 'projects:read'], ['project_task', 'projects:read'], ['canvas', 'canvas:read'], ['canvas_folder', 'canvas:read'],
]);
router.get('/history', withAuth(['contacts:read', 'organizations:read', 'deals:read', 'leads:read', 'activities:read', 'projects:read', 'canvas:read'], NoBody, async (req) => {
  const { entityType, entityId } = req.query;
  if (!entityType || !entityId) throw badRequest('entityType and entityId are required');
  if (!/^[a-z_]{1,40}$/.test(entityType) || !Id.safeParse(entityId).success) throw badRequest('Invalid entityType or entityId');
  const area = HISTORY_AREA.get(entityType);
  if (!area || !req.can(area)) throw forbidden();
  const res = await doc.send(new QueryCommand({
    TableName: tables.events, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `ENT#${entityType}#${entityId}` },
    ScanIndexForward: false, Limit: pageLimit(req.query, 100),
  }));
  return { items: (res.Items ?? []).map((i) => CrmEvent.parse(i)) };
}));

export const handler = router.handle;
