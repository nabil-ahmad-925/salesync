import { z } from 'zod';
import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { orgRepo, contactRepo, leadRepo, dealRepo, activityRepo, noteRepo, fileRepo, threadRepo, duplicateRuleRepo, searchPk, userRepo, channelRepo } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { listChildIds, relDelete, relPut } from '../../shared/db/relations';
import { eventItem, transact, bump, diffChanges, type TxItem } from '../../shared/db/tx';
import { newId, nowIso, normalize, searchPrefix } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { resolveFilter } from '../../shared/http/with-saved-filter';
import type { Permission } from '../../shared/types/permissions';
import { visible } from '../../shared/http/visible';
import { assertCanDelete } from '../../shared/http/permissions';
import { badRequest, conflict, forbidden, notFound } from '../../shared/http/errors';
import { CreateContactInput, UpdateContactInput, type Contact } from '../../shared/types/contact';
import { CreateOrganizationInput, UpdateOrganizationInput, type Organization } from '../../shared/types/organization';
import { CreateImportInput, ImportJob } from '../../shared/types/import';
import { createContact, deleteContact, updateContact, cleanPoints } from '../../shared/domain/contacts';
import { createLead } from '../../shared/domain/leads';
import { detachOrganizationReferences } from '../../shared/domain/organizations';
import { Id } from '../../shared/types/primitives';
import { CreateLeadInput, LeadValue } from '../../shared/types/lead';
import { presignUpload } from '../../shared/services';
import { defaultDuplicateRules, previewDuplicates } from '../../shared/domain/duplicates';
import { DuplicateEntityType, PutDuplicateRulesInput, type DuplicateEntityType as DuplicateEntity } from '../../shared/types/duplicate-rules';
import { validateDuplicateRules } from '../../shared/domain/duplicates';

const router = createRouter();
// Record ids are 26 characters. Reject anything else with 400 instead of looking it up and answering 404.
const idParam = (req: Req): string => {
  const id = req.params.id!;
  if (!Id.safeParse(id).success) throw badRequest('Invalid id');
  return id;
};

const CONTACT_FILTERS = { ownerId: 'ownerId', statusId: 'statusId', labelId: 'labelIds', organizationId: 'organizationId', sourceChannelId: 'sourceChannelId' };
const ORG_FILTERS = { ownerId: 'ownerId', labelId: 'labelIds', industryId: 'industryId' };

                                                                                                       
async function listEntities<T extends { id: string }>(req: Req, cfg: {
  entity: 'CONTACT' | 'ORG';
  repo: { query: (o: never) => Promise<{ items: T[]; nextCursor?: string }>; getMany: (ids: string[]) => Promise<T[]> };
  filters: Record<string, string>;
}) {
  const limit = pageLimit(req.query);
  const filter = await resolveFilter<T>(req, cfg.filters);
  const forward = req.query.sort === 'asc';
  const q = req.query.q?.trim();
  const base = { limit, cursor: req.query.cursor, filter, forward } as const;
  const run = (o: object) => cfg.repo.query({ ...base, ...o } as never);
  if (q && q.length >= 2) return run({ index: 'GSI5', pk: searchPk(cfg.entity, q), skBegins: searchPrefix(q), forward: true });
  if (cfg.entity === 'CONTACT' && req.query.organizationId) {
    const ids = await listChildIds({ type: 'ORG', id: req.query.organizationId }, 'CONTACT#', { limit, cursor: req.query.cursor });
    const contacts = await cfg.repo.getMany(ids.items);
    return { items: filter ? contacts.filter(filter) : contacts, nextCursor: ids.nextCursor };
  }
  if (cfg.entity === 'CONTACT' && req.query.statusId) return run({ index: 'GSI4', pk: `CONTACT#STATUS#${req.query.statusId}`, forward: true });
  return run({ index: 'GSI2', pk: `TYPE#${cfg.entity}` });
}

router.get('/contacts', withAuth('contacts:read', NoBody, (req) => listEntities<Contact>(req, { entity: 'CONTACT', repo: contactRepo as never, filters: CONTACT_FILTERS })));
router.post('/contacts', withAuth('contacts:create', CreateContactInput, (req, body) => createContact(body, req.ctx.userId), { status: 201 }));

async function runDuplicatePreview(entityType: DuplicateEntityType) {
  const rules = await duplicateRuleRepo.get(entityType) ?? defaultDuplicateRules(entityType);
  return { rules, ...(await previewDuplicates(entityType, rules)) };
}

router.get('/contacts/duplicates', withAuth('contacts:read', NoBody, async () => {
  const preview = await runDuplicatePreview('contact');
  return { items: preview.groups.map((group) => group.items), configured: preview.rules.rules.length > 0, scanned: preview.scanned, truncated: preview.truncated };
}));
router.get('/contacts/duplicates/preview', withAuth('contacts:read', NoBody, async () => {
  const preview = await runDuplicatePreview('contact');
  return { items: preview.groups, configured: preview.rules.rules.length > 0, scanned: preview.scanned, truncated: preview.truncated };
}));
router.post('/duplicate-rules/preview', withAuth(null, PutDuplicateRulesInput, async (req, body) => {
  const parsedType = DuplicateEntityType.safeParse(req.query.entityType);
  if (!parsedType.success) throw badRequest('entityType must be contact or organization');
  const entityType: DuplicateEntity = parsedType.data;
  const readPermission = entityType === 'contact' ? 'contacts:read' : 'organizations:read';
  if (!req.can('settings:read') || !req.can(readPermission)) throw forbidden();
  validateDuplicateRules(entityType, body.rules);
  const preview = await previewDuplicates(entityType, body);
  return { items: preview.groups, configured: body.rules.length > 0, scanned: preview.scanned, truncated: preview.truncated };
}));

const MergeInput = z.object({ targetId: Id, sourceId: Id });
router.post('/contacts/merge', withAuth('contacts:update', MergeInput, async (req, body) => {
  if (body.targetId === body.sourceId) throw badRequest('Pick two different contacts');
  const [target, source] = await Promise.all([contactRepo.require(body.targetId, 'target contact'), contactRepo.require(body.sourceId, 'source contact')]);
  assertCanDelete(req, 'contacts', source.ownerId);
  const earliest = (a: string | null, b: string | null) => (a && b ? (a < b ? a : b) : a ?? b);
  const patch = {
    emails: cleanPoints([...target.emails, ...source.emails], true), phones: cleanPoints([...target.phones, ...source.phones]),
    labelIds: [...new Set([...target.labelIds, ...source.labelIds])], followerIds: [...new Set([...target.followerIds, ...source.followerIds])],
    organizationId: target.organizationId ?? source.organizationId, statusId: target.statusId ?? source.statusId,
    linkedinUrl: target.linkedinUrl ?? source.linkedinUrl, sourceChannelId: target.sourceChannelId ?? source.sourceChannelId,
    firstReachedAt: earliest(target.firstReachedAt, source.firstReachedAt), repliedAt: earliest(target.repliedAt, source.repliedAt),
    openDealsCount: target.openDealsCount + source.openDealsCount, closedDealsCount: target.closedDealsCount + source.closedDealsCount,
    totalActivities: target.totalActivities + source.totalActivities, doneActivities: target.doneActivities + source.doneActivities,
    undoneActivities: target.undoneActivities + source.undoneActivities,
  };
  const { item, next } = contactRepo.buildUpdate(target, patch);
  const items: TxItem[] = [item, contactRepo.buildSoftDelete(source)];
  for (const e of source.emails) {
    items.push({ Put: { TableName: tables.contacts, Item: { PK: `UNIQ#EMAIL#${e.value.toLowerCase()}`, SK: 'META', linkedContactId: target.id, entityType: 'Unique', schemaVersion: 1 } } });
  }
  if (source.organizationId) {
    items.push(relDelete(`CONTACT#${source.id}`, { type: 'ORG', id: source.organizationId }));
                                                                                                                             
    if (!target.organizationId) items.push(relPut(`CONTACT#${target.id}`, { type: 'ORG', id: source.organizationId }));
    else items.push(bump(`ORG#${source.organizationId}`, { contactsCount: -1 }));
  }
  items.push(eventItem({ entityType: 'contact', entityId: target.id, actorId: req.ctx.userId, type: 'updated', ownerId: target.ownerId, channelId: target.sourceChannelId, meta: { mergedFrom: source.id } }));
  items.push(eventItem({ entityType: 'contact', entityId: source.id, actorId: req.ctx.userId, type: 'deleted', ownerId: source.ownerId, channelId: source.sourceChannelId, meta: { mergedInto: target.id } }));
  const childKeys = await contactChildKeys(source.id);
  const childMoves = await Promise.all(childKeys.map((key) => contactChildMove(key, source.id, target.id)));
  for (const move of childMoves) items.push(...move);
  if (items.length > 100) throw badRequest('This contact has too many linked records to merge atomically. No records were changed.');
  await transact(items);
  return next;
}));

                                                                                                                         
async function contactChildKeys(sourceId: string): Promise<string[]> {
  const keys = new Set<string>();
  let cursor: Record<string, unknown> | undefined;
  do {
    const page = await doc.send(new QueryCommand({
      TableName: tables.relationships,
      IndexName: 'GSI3',
      KeyConditionExpression: 'GSI3PK = :pk',
      ExpressionAttributeValues: { ':pk': `REL#CONTACT#${sourceId}` },
      ExclusiveStartKey: cursor,
    }));
    for (const row of page.Items ?? []) if (typeof row.GSI3SK === 'string') keys.add(row.GSI3SK);
    cursor = page.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (cursor);
  return [...keys];
}

function replaceContactIds(ids: string[], sourceId: string, targetId: string): string[] {
  return [...new Set(ids.map((id) => id === sourceId ? targetId : id))];
}

async function contactChildMove(childPk: string, sourceId: string, targetId: string): Promise<TxItem[]> {
  const [prefix, id] = childPk.split('#');
  if (!prefix || !id) throw badRequest('A linked record has an invalid relationship key. No records were changed.');
  let update: TxItem | undefined;
  if (prefix === 'DEAL') {
    const deal = await dealRepo.get(id);
    if (deal && (deal.contactId === sourceId || deal.participantIds.includes(sourceId))) {
      const contactId = deal.contactId === sourceId ? targetId : deal.contactId;
      const participantIds = replaceContactIds(deal.participantIds, sourceId, targetId).filter((participantId) => participantId !== contactId);
      update = dealRepo.buildUpdate(deal, { contactId, participantIds }).item;
    }
  } else if (prefix === 'LEAD') {
    const lead = await leadRepo.get(id);
    if (lead?.contactId === sourceId) update = leadRepo.buildUpdate(lead, { contactId: targetId }).item;
  } else if (prefix === 'ACT') {
    const activity = await activityRepo.get(id);
    if (activity?.contactId === sourceId) update = activityRepo.buildUpdate(activity, { contactId: targetId }).item;
  } else if (prefix === 'NOTE') {
    const note = await noteRepo.get(id);
    if (note?.links.contactIds.includes(sourceId)) update = noteRepo.buildUpdate(note, { links: { ...note.links, contactIds: replaceContactIds(note.links.contactIds, sourceId, targetId) } }).item;
  } else if (prefix === 'FILE') {
    const file = await fileRepo.get(id);
    if (file?.links.contactIds.includes(sourceId)) update = fileRepo.buildUpdate(file, { links: { ...file.links, contactIds: replaceContactIds(file.links.contactIds, sourceId, targetId) } }).item;
  } else if (prefix === 'THREAD') {
    const thread = await threadRepo.get(id);
    if (thread?.links.contactIds.includes(sourceId)) update = threadRepo.buildUpdate(thread, { links: { ...thread.links, contactIds: replaceContactIds(thread.links.contactIds, sourceId, targetId) } }).item;
  } else {
    throw badRequest(`Cannot safely merge a contact linked to ${prefix}. No records were changed.`);
  }
  return [
    ...(update ? [update] : []),
    relDelete(childPk, { type: 'CONTACT', id: sourceId }),
    ...(update ? [relPut(childPk, { type: 'CONTACT', id: targetId })] : []),
  ];
}
router.get('/contacts/{id}', withAuth('contacts:read', NoBody, async (req) => {
  const contact = await contactRepo.require(idParam(req), 'contact');
  const organization = contact.organizationId ? await orgRepo.get(contact.organizationId) : null;
  return { ...contact, organization: visible(req, 'organizations', organization) };
}));
router.patch('/contacts/{id}', withAuth('contacts:update', UpdateContactInput, (req, body) => updateContact(idParam(req), body, req.ctx.userId)));
router.delete('/contacts/{id}', withAuth('contacts:read', NoBody, async (req) => {
  const contact = await contactRepo.require(idParam(req), 'contact');
  assertCanDelete(req, 'contacts', contact.ownerId);
  await deleteContact(contact, req.ctx.userId);
  return { ok: true };
}));

const ConvertToLeadInput = z.object({ title: CreateLeadInput.shape.title.optional(), value: LeadValue.nullable().optional(), sourceChannelId: Id.nullable().optional() });
router.post('/contacts/{id}/convert-to-lead', withAuth('leads:create', ConvertToLeadInput, async (req, body) => {
  const contact = await contactRepo.require(idParam(req), 'contact');
  if (body.sourceChannelId && !(await channelRepo.get(body.sourceChannelId))) throw badRequest('Unknown sourceChannelId');
  // One open lead per contact: converting the same contact again would create a duplicate.
  const linked = await leadRepo.getMany((await listChildIds({ type: 'CONTACT', id: contact.id }, 'LEAD#', { limit: 100 })).items);
  if (linked.some((l) => l.contactId === contact.id && !l.isArchived)) throw conflict('This contact already has an open lead');
  return createLead({
    title: body.title ?? contact.name, contactId: contact.id, organizationId: contact.organizationId, ownerId: contact.ownerId,
    value: body.value ?? null, sourceChannelId: body.sourceChannelId ?? contact.sourceChannelId, sourceOrigin: 'manual',
  }, req.ctx.userId);
}, { status: 201 }));

                     
router.get('/organizations', withAuth('organizations:read', NoBody, (req) => listEntities<Organization>(req, { entity: 'ORG', repo: orgRepo as never, filters: ORG_FILTERS })));
router.post('/organizations', withAuth('organizations:create', CreateOrganizationInput, async (req, body) => {
  const now = nowIso();
  const org: Organization = {
    id: newId(), name: body.name, ownerId: body.ownerId ?? req.ctx.userId, followerIds: body.followerIds ?? [], labelIds: body.labelIds ?? [],
    address: body.address ?? null, website: body.website ?? null, linkedinUrl: body.linkedinUrl ?? null, industryId: body.industryId ?? null,
    annualRevenue: body.annualRevenue ?? null, numberOfEmployees: body.numberOfEmployees ?? null, contactsCount: 0, openDealsCount: 0,
    closedDealsCount: 0, totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null, nextActivityAt: null,
    createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  };
  await transact([orgRepo.buildPut(org), eventItem({ entityType: 'organization', entityId: org.id, actorId: req.ctx.userId, type: 'created', ownerId: org.ownerId, meta: { name: org.name } })]);
  return org;
}, { status: 201 }));
router.get('/organizations/duplicates', withAuth('organizations:read', NoBody, async () => {
  const preview = await runDuplicatePreview('organization');
  return { items: preview.groups.map((group) => group.items), configured: preview.rules.rules.length > 0, scanned: preview.scanned, truncated: preview.truncated };
}));
router.get('/organizations/duplicates/preview', withAuth('organizations:read', NoBody, async () => {
  const preview = await runDuplicatePreview('organization');
  return { items: preview.groups, configured: preview.rules.rules.length > 0, scanned: preview.scanned, truncated: preview.truncated };
}));
router.get('/organizations/{id}', withAuth('organizations:read', NoBody, async (req) => {
  const org = await orgRepo.require(idParam(req), 'organization');
  const ids = await listChildIds({ type: 'ORG', id: org.id }, 'CONTACT#', { limit: 100 });
  return { ...org, contacts: (await contactRepo.getMany(ids.items)).map((c) => visible(req, 'contacts', c)) };
}));
router.patch('/organizations/{id}', withAuth('organizations:update', UpdateOrganizationInput, async (req, body) => {
  const existing = await orgRepo.require(idParam(req), 'organization');
  const { item, next } = orgRepo.buildUpdate(existing, body);
  const changes = diffChanges(existing, next, ['name', 'ownerId', 'labelIds', 'address', 'website', 'linkedinUrl', 'industryId', 'annualRevenue', 'numberOfEmployees']);
  await transact([item, ...(changes.length ? [eventItem({ entityType: 'organization', entityId: existing.id, actorId: req.ctx.userId, type: 'updated', ownerId: next.ownerId, changes })] : [])]);
  return next;
}));
router.delete('/organizations/{id}', withAuth('organizations:read', NoBody, async (req) => {
  const org = await orgRepo.require(idParam(req), 'organization');
  assertCanDelete(req, 'organizations', org.ownerId);
  await detachOrganizationReferences(org.id, req.ctx.userId);
  await transact([orgRepo.buildSoftDelete(org), eventItem({ entityType: 'organization', entityId: org.id, actorId: req.ctx.userId, type: 'deleted', ownerId: org.ownerId, meta: { name: org.name } })]);
  return { ok: true };
}));

                                                                                          
router.post('/imports', withAuth(null, CreateImportInput, async (req, body) => {
  if (!req.can(body.kind === 'lead' ? 'leads:create' : 'contacts:create')) throw forbidden();
  if (body.defaultOwnerId) {
    const owner = await userRepo.get(body.defaultOwnerId);
    if (!owner || owner.tenantId !== req.ctx.tenantId || !owner.isActive) throw badRequest('Unknown or inactive defaultOwnerId');
  }
  if (body.defaultChannelId && !(await channelRepo.get(body.defaultChannelId))) throw badRequest('Unknown defaultChannelId');
  const id = newId();
  const s3Key = `imports/${req.ctx.tenantId}/${id}.csv`;
  const now = nowIso();
  const job: ImportJob = { id, kind: body.kind, fileName: body.fileName, s3Key, status: 'pending', total: 0, created: 0, skipped: 0, errors: [], createdBy: req.ctx.userId, createdAt: now, updatedAt: now };
  await doc.send(new PutCommand({ TableName: tables.imports, Item: { PK: `IMPORT#${id}`, SK: 'META', entityType: 'Import', schemaVersion: 1, defaultChannelId: body.defaultChannelId, defaultOwnerId: body.defaultOwnerId, ...job } }));
  return { id, uploadUrl: await presignUpload(s3Key, 'text/csv'), s3Key };
}, { status: 201 }));
router.get('/imports/{id}', withAuth(null, NoBody, async (req) => {
  const res = await doc.send(new GetCommand({ TableName: tables.imports, Key: { PK: `IMPORT#${idParam(req)}`, SK: 'META' } }));
  if (!res.Item) throw notFound('import');
  const job = ImportJob.parse(res.Item);
  if (!req.can(job.kind === 'lead' ? 'leads:read' : 'contacts:read')) throw forbidden();
  return job;
}));

                                                      
router.get('/search', withAuth(['contacts:read', 'organizations:read', 'leads:read', 'deals:read'], NoBody, async (req) => {
  const q = (req.query.q ?? '').trim();
  if (q.length < 2) return { contacts: [], organizations: [], leads: [], deals: [] };
  const n = searchPrefix(q);
  const go = <T>(area: Permission, entity: string, repo: { query: (o: never) => Promise<{ items: T[] }> }): Promise<T[]> => !req.can(area) ? Promise.resolve([]) : repo.query({ index: 'GSI5', pk: searchPk(entity, n), skBegins: n, limit: 8 } as never).then((r) => r.items);
  const [contacts, organizations, leads, deals] = await Promise.all([go('contacts:read', 'CONTACT', contactRepo as never), go('organizations:read', 'ORG', orgRepo as never), go('leads:read', 'LEAD', leadRepo as never), go('deals:read', 'DEAL', dealRepo as never)]);
  if (req.can('contacts:read') && q.includes('@') && q.length <= 320) {
    const hit = await doc.send(new GetCommand({ TableName: tables.contacts, Key: { PK: `UNIQ#EMAIL#${q.toLowerCase()}`, SK: 'META' } }));
    const p = hit.Item ? await contactRepo.get(String(hit.Item.linkedContactId)) : null;
    if (p && !(contacts as Contact[]).some((x) => x.id === p.id)) (contacts as Contact[]).unshift(p);
  }
  return { contacts, organizations, leads, deals };
}));

export const handler = router.handle;
