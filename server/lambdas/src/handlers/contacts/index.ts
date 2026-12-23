import { z } from 'zod';
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { orgRepo, contactRepo, leadRepo, dealRepo, searchPk } from '../../shared/db/repos';
import { doc, tables, tableForEntityKey } from '../../shared/db/client';
import { listChildIds, relDelete, relPut } from '../../shared/db/relations';
import { eventItem, transact, bump, diffChanges, type TxItem } from '../../shared/db/tx';
import { newId, nowIso, normalize } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { resolveFilter } from '../../shared/http/with-saved-filter';
import { assertCanDelete } from '../../shared/http/permissions';
import { badRequest, notFound } from '../../shared/http/errors';
import { CreateContactInput, UpdateContactInput, type Contact } from '../../shared/types/contact';
import { CreateOrganizationInput, UpdateOrganizationInput, type Organization } from '../../shared/types/organization';
import { CreateImportInput, ImportJob } from '../../shared/types/import';
import { createContact, deleteContact, updateContact, cleanPoints } from '../../shared/domain/contacts';
import { createLead } from '../../shared/domain/leads';
import { Id, Money } from '../../shared/types/primitives';
import { presignUpload } from '../../shared/services';

const router = createRouter();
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
  if (q && q.length >= 2) return run({ index: 'GSI5', pk: searchPk(cfg.entity, q), skBegins: normalize(q), forward: true });
  if (cfg.entity === 'CONTACT' && req.query.organizationId) {
    const ids = await listChildIds({ type: 'ORG', id: req.query.organizationId }, 'CONTACT#', { limit, cursor: req.query.cursor });
    const contacts = await cfg.repo.getMany(ids.items);
    return { items: filter ? contacts.filter(filter) : contacts, nextCursor: ids.nextCursor };
  }
  if (cfg.entity === 'CONTACT' && req.query.statusId) return run({ index: 'GSI4', pk: `CONTACT#STATUS#${req.query.statusId}`, forward: true });
  return run({ index: 'GSI2', pk: `TYPE#${cfg.entity}` });
}

router.get('/contacts', withAuth('contacts:read', NoBody, (req) => listEntities<Contact>(req, { entity: 'CONTACT', repo: contactRepo as never, filters: CONTACT_FILTERS })));
router.post('/contacts', withAuth('contacts:write', CreateContactInput, (req, body) => createContact(body, req.ctx.userId), { status: 201 }));

router.get('/contacts/duplicates', withAuth('contacts:read', NoBody, async () => {
  const groups = new Map<string, Contact[]>();
  let cursor: string | undefined;
  let scanned = 0;
  do {
    const page = await contactRepo.query({ index: 'GSI2', pk: 'TYPE#CONTACT', limit: 100, cursor });
    for (const p of page.items) {
      for (const key of [normalize(p.name), ...(p.linkedinUrl ? [`li:${p.linkedinUrl.toLowerCase().replace(/\/$/, '')}`] : [])]) {
        groups.set(key, [...(groups.get(key) ?? []), p]);
      }
    }
    scanned += page.items.length; cursor = page.nextCursor;
  } while (cursor && scanned < 20_000);
  const seen = new Set<string>();
  const items = [...groups.values()].filter((g) => g.length > 1).map((g) => [...new Map(g.map((p) => [p.id, p])).values()])
    .filter((g) => g.length > 1).filter((g) => { const k = g.map((p) => p.id).sort().join(); if (seen.has(k)) return false; seen.add(k); return true; });
  return { items };
}));

const MergeInput = z.object({ targetId: Id, sourceId: Id });
router.post('/contacts/merge', withAuth('contacts:write', MergeInput, async (req, body) => {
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
  await transact(items);
  await repointChildren(source.id, target.id);
  return next;
}));

                                                                                                                         
async function repointChildren(sourceId: string, targetId: string) {
  const rows = await doc.send(new QueryCommand({
    TableName: tables.relationships, IndexName: 'GSI3', KeyConditionExpression: 'GSI3PK = :p', ExpressionAttributeValues: { ':p': `REL#CONTACT#${sourceId}` },
  }));
  for (const row of rows.Items ?? []) {
    const childPk = String(row.GSI3SK);
    const key = { PK: childPk, SK: 'META' };
    const prefix = childPk.split('#')[0];
    const got = await doc.send(new GetCommand({ TableName: tableForEntityKey(childPk), Key: key }));
    if (!got.Item) continue;
    const swap = (ids: string[]) => [...new Set(ids.map((i) => (i === sourceId ? targetId : i)))];
    const sets: Record<string, unknown> = {};
    if (prefix === 'DEAL') { if (got.Item.contactId === sourceId) sets.contactId = targetId; sets.participantIds = swap((got.Item.participantIds as string[]) ?? []); }
    else if (prefix === 'LEAD' || prefix === 'ACT') { if (got.Item.contactId === sourceId) sets.contactId = targetId; }
    else if (got.Item.links) sets.links = { ...(got.Item.links as object), contactIds: swap(((got.Item.links as { contactIds: string[] }).contactIds) ?? []) };
    const names: Record<string, string> = {}; const values: Record<string, unknown> = {};
    const expr = Object.entries(sets).map(([k, v], i) => { names[`#k${i}`] = k; values[`:v${i}`] = v; return `#k${i} = :v${i}`; });
    if (expr.length) await doc.send(new UpdateCommand({ TableName: tableForEntityKey(childPk), Key: key, UpdateExpression: `SET ${expr.join(', ')}`, ExpressionAttributeNames: names, ExpressionAttributeValues: values }));
    await transact([relDelete(childPk, { type: 'CONTACT', id: sourceId }), relPut(childPk, { type: 'CONTACT', id: targetId })]);
  }
}

router.get('/contacts/{id}', withAuth('contacts:read', NoBody, async (req) => {
  const contact = await contactRepo.require(req.params.id!, 'contact');
  const organization = contact.organizationId ? await orgRepo.get(contact.organizationId) : null;
  return { ...contact, organization };
}));
router.patch('/contacts/{id}', withAuth('contacts:write', UpdateContactInput, (req, body) => updateContact(req.params.id!, body, req.ctx.userId)));
router.delete('/contacts/{id}', withAuth('contacts:read', NoBody, async (req) => {
  const contact = await contactRepo.require(req.params.id!, 'contact');
  assertCanDelete(req, 'contacts', contact.ownerId);
  await deleteContact(contact, req.ctx.userId);
  return { ok: true };
}));

const ConvertToLeadInput = z.object({ title: z.string().min(1).optional(), value: Money.nullable().optional(), sourceChannelId: Id.nullable().optional() });
router.post('/contacts/{id}/convert-to-lead', withAuth(['contacts:write', 'leads:write'], ConvertToLeadInput, async (req, body) => {
  const contact = await contactRepo.require(req.params.id!, 'contact');
  return createLead({
    title: body.title ?? contact.name, contactId: contact.id, organizationId: contact.organizationId, ownerId: contact.ownerId,
    value: body.value ?? null, sourceChannelId: body.sourceChannelId ?? contact.sourceChannelId, sourceOrigin: 'manual',
  }, req.ctx.userId);
}, { status: 201 }));

                     
router.get('/organizations', withAuth('organizations:read', NoBody, (req) => listEntities<Organization>(req, { entity: 'ORG', repo: orgRepo as never, filters: ORG_FILTERS })));
router.post('/organizations', withAuth('organizations:write', CreateOrganizationInput, async (req, body) => {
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
router.get('/organizations/{id}', withAuth('organizations:read', NoBody, async (req) => {
  const org = await orgRepo.require(req.params.id!, 'organization');
  const ids = await listChildIds({ type: 'ORG', id: org.id }, 'CONTACT#', { limit: 100 });
  return { ...org, contacts: await contactRepo.getMany(ids.items) };
}));
router.patch('/organizations/{id}', withAuth('organizations:write', UpdateOrganizationInput, async (req, body) => {
  const existing = await orgRepo.require(req.params.id!, 'organization');
  const { item, next } = orgRepo.buildUpdate(existing, body);
  const changes = diffChanges(existing, next, ['name', 'ownerId', 'labelIds', 'address', 'website', 'linkedinUrl', 'industryId', 'annualRevenue', 'numberOfEmployees']);
  await transact([item, ...(changes.length ? [eventItem({ entityType: 'organization', entityId: existing.id, actorId: req.ctx.userId, type: 'updated', ownerId: next.ownerId, changes })] : [])]);
  return next;
}));
router.delete('/organizations/{id}', withAuth('organizations:read', NoBody, async (req) => {
  const org = await orgRepo.require(req.params.id!, 'organization');
  assertCanDelete(req, 'organizations', org.ownerId);
  await transact([orgRepo.buildSoftDelete(org), eventItem({ entityType: 'organization', entityId: org.id, actorId: req.ctx.userId, type: 'deleted', ownerId: org.ownerId, meta: { name: org.name } })]);
  return { ok: true };
}));

                                                                                          
router.post('/imports', withAuth('contacts:write', CreateImportInput, async (req, body) => {
  const id = newId();
  const s3Key = `imports/${req.ctx.tenantId}/${id}.csv`;
  const now = nowIso();
  const job: ImportJob = { id, fileName: body.fileName, s3Key, status: 'pending', total: 0, created: 0, skipped: 0, errors: [], createdBy: req.ctx.userId, createdAt: now, updatedAt: now };
  await doc.send(new PutCommand({ TableName: tables.imports, Item: { PK: `IMPORT#${id}`, SK: 'META', entityType: 'Import', schemaVersion: 1, defaultChannelId: body.defaultChannelId, ...job } }));
  return { id, uploadUrl: await presignUpload(s3Key, 'text/csv'), s3Key };
}, { status: 201 }));
router.get('/imports/{id}', withAuth('contacts:write', NoBody, async (req) => {
  const res = await doc.send(new GetCommand({ TableName: tables.imports, Key: { PK: `IMPORT#${req.params.id}`, SK: 'META' } }));
  if (!res.Item) throw notFound('import');
  return ImportJob.parse(res.Item);
}));

                                                      
router.get('/search', withAuth('contacts:read', NoBody, async (req) => {
  const q = (req.query.q ?? '').trim();
  if (q.length < 2) return { contacts: [], organizations: [], leads: [], deals: [] };
  const n = normalize(q);
  const go = <T>(entity: string, repo: { query: (o: never) => Promise<{ items: T[] }> }) => repo.query({ index: 'GSI5', pk: searchPk(entity, n), skBegins: n, limit: 8 } as never).then((r) => r.items);
  const [contacts, organizations, leads, deals] = await Promise.all([go('CONTACT', contactRepo as never), go('ORG', orgRepo as never), go('LEAD', leadRepo as never), go('DEAL', dealRepo as never)]);
  if (q.includes('@')) {
    const hit = await doc.send(new GetCommand({ TableName: tables.contacts, Key: { PK: `UNIQ#EMAIL#${q.toLowerCase()}`, SK: 'META' } }));
    const p = hit.Item ? await contactRepo.get(String(hit.Item.linkedContactId)) : null;
    if (p && !(contacts as Contact[]).some((x) => x.id === p.id)) (contacts as Contact[]).unshift(p);
  }
  return { contacts, organizations, leads, deals };
}));

export const handler = router.handle;
