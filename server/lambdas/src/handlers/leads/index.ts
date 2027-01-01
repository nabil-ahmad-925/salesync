import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { leadRepo, contactRepo, orgRepo, channelRepo, searchPk } from '../../shared/db/repos';
import { eventItem, transact, diffChanges } from '../../shared/db/tx';
import { listChildIds, syncRelations } from '../../shared/db/relations';
import { nowIso, normalize, searchPrefix } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { resolveFilter } from '../../shared/http/with-saved-filter';
import { assertCanDelete } from '../../shared/http/permissions';
import { visible } from '../../shared/http/visible';
import { badRequest, conflict, forbidden, notFound } from '../../shared/http/errors';
import { CreateLeadInput, UpdateLeadInput, ConvertLeadInput, type Lead } from '../../shared/types/lead';
import { createLead, assertValidOwnerAndLabels } from '../../shared/domain/leads';
import { createDeal } from '../../shared/domain/deals';

const router = createRouter();
const FILTERS = { ownerId: 'ownerId', labelId: 'labelIds', sourceChannelId: 'sourceChannelId' };

router.get('/leads', withAuth('leads:read', NoBody, async (req) => {
  const filter = await resolveFilter<Lead>(req, FILTERS);
  const base = { limit: pageLimit(req.query), cursor: req.query.cursor, filter, forward: req.query.sort === 'asc' } as const;
  const q = req.query.q?.trim();
  const archived = req.query.archived === 'true';
  if (req.query.contactId) {
    const ids = await listChildIds({ type: 'CONTACT', id: req.query.contactId }, 'LEAD#', { limit: base.limit, cursor: base.cursor });
    const linked = await leadRepo.getMany(ids.items);
    const items = linked.filter((lead) => lead.contactId === req.query.contactId
      && (req.query.archived === undefined || lead.isArchived === archived)
      && (!q || q.length < 2 || normalize(lead.title).includes(normalize(q)))
      && (!filter || filter(lead)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { items, nextCursor: ids.nextCursor };
  }
  const mine = req.query.mine === 'true';
  if (q && q.length >= 2) return leadRepo.query({ ...base, index: 'GSI5', pk: searchPk('LEAD', q), skBegins: searchPrefix(q), forward: true, filter: (l) => l.isArchived === archived && (!mine || l.ownerId === req.ctx.userId) && (!filter || filter(l)) });
  if (mine) return leadRepo.query({ ...base, index: 'GSI1', pk: `OWNER#${req.ctx.userId}#LEAD`, filter: (l) => l.isArchived === archived && (!filter || filter(l)) });
  return leadRepo.query({ ...base, index: 'GSI4', pk: `LEAD#ARCHIVED#${archived ? 1 : 0}` });
}));
router.post('/leads', withAuth('leads:create', CreateLeadInput, async (req, body) => {
  await assertValidOwnerAndLabels(body, req.ctx.tenantId);
  return createLead(body, req.ctx.userId);
}, { status: 201 }));
router.get('/leads/{id}', withAuth('leads:read', NoBody, async (req) => {
  const lead = await leadRepo.require(req.params.id!, 'lead');
  const [contact, organization] = await Promise.all([lead.contactId ? contactRepo.get(lead.contactId) : null, lead.organizationId ? orgRepo.get(lead.organizationId) : null]);
  return { ...lead, contact: visible(req, 'contacts', contact), organization: visible(req, 'organizations', organization) };
}));
router.patch('/leads/{id}', withAuth('leads:update', UpdateLeadInput, async (req, body) => {
  const existing = await leadRepo.require(req.params.id!, 'lead');
  if (existing.convertedDealId) throw conflict('A converted lead cannot be edited');
  await assertValidOwnerAndLabels({ ownerId: body.ownerId, labelIds: body.labelIds }, req.ctx.tenantId);
  if (body.contactId && !(await contactRepo.get(body.contactId))) throw notFound('contact');
  if (body.organizationId && !(await orgRepo.get(body.organizationId))) throw notFound('organization');
  if (body.sourceChannelId && !(await channelRepo.get(body.sourceChannelId))) throw badRequest('Unknown sourceChannelId');
  const { item, next } = leadRepo.buildUpdate(existing, body);
  const parents = [...(next.contactId ? [{ type: 'CONTACT' as const, id: next.contactId }] : []), ...(next.organizationId ? [{ type: 'ORG' as const, id: next.organizationId }] : [])];
  const rel = body.contactId !== undefined || body.organizationId !== undefined ? await syncRelations(`LEAD#${existing.id}`, parents) : [];
  const changes = diffChanges(existing, next, ['title', 'ownerId', 'labelIds', 'value', 'expectedCloseDate', 'contactId', 'organizationId', 'sourceChannelId', 'sourceChannelRef']);
  await transact([item, ...rel, ...(changes.length ? [eventItem({ entityType: 'lead', entityId: existing.id, actorId: req.ctx.userId, type: 'updated', channelId: next.sourceChannelId, ownerId: next.ownerId, changes })] : [])]);
  return next;
}));
router.delete('/leads/{id}', withAuth('leads:read', NoBody, async (req) => {
  const lead = await leadRepo.require(req.params.id!, 'lead');
  assertCanDelete(req, 'leads', lead.ownerId);
  await transact([leadRepo.buildSoftDelete(lead), eventItem({ entityType: 'lead', entityId: lead.id, actorId: req.ctx.userId, type: 'deleted', ownerId: lead.ownerId, channelId: lead.sourceChannelId })]);
  return { ok: true };
}));

const setArchived = (archive: boolean) => withAuth('leads:update', NoBody, async (req) => {
  const lead = await leadRepo.require(req.params.id!, 'lead');
  if (!archive && lead.convertedDealId) throw conflict('A converted lead cannot be unarchived');
  const { item, next } = leadRepo.buildUpdate(lead, { isArchived: archive, archivedAt: archive ? nowIso() : null });
  await transact([item, eventItem({ entityType: 'lead', entityId: lead.id, actorId: req.ctx.userId, type: 'updated', channelId: lead.sourceChannelId, ownerId: lead.ownerId, changes: [{ field: 'isArchived', from: lead.isArchived, to: archive }] })]);
  return next;
});
router.post('/leads/{id}/archive', setArchived(true));
router.post('/leads/{id}/unarchive', setArchived(false));

   
                                                                                                   
                                                                                                            
   
router.post('/leads/{id}/convert', withAuth('leads:update', ConvertLeadInput, async (req, body) => {
  if (!req.can('deals:create')) throw forbidden();
  const lead = await leadRepo.require(req.params.id!, 'lead');
  if (lead.convertedDealId) throw conflict('This lead was already converted');
  if (lead.isArchived) throw conflict('An archived lead cannot be converted; unarchive it first');
  const now = nowIso();
  const deal = await createDeal({
    input: {
      title: lead.title, pipelineId: body.pipelineId, stageId: body.stageId, value: lead.value ?? { amount: 0, currency: 'USD' },
      ownerId: lead.ownerId, labelIds: lead.labelIds, contactId: lead.contactId, organizationId: lead.organizationId,
      expectedCloseDate: lead.expectedCloseDate, sourceOrigin: lead.sourceOrigin, sourceChannelId: lead.sourceChannelId, sourceChannelRef: lead.sourceChannelRef,
    },
    actorId: req.ctx.userId, originLeadId: lead.id,
    extra: (d) => [
                                                                                                   
      leadRepo.buildUpdate(lead, { isArchived: true, archivedAt: now, convertedAt: now, convertedDealId: d.id }, { condition: { expr: 'convertedDealId = :none', values: { ':none': null } } }).item,
      eventItem({ entityType: 'lead', entityId: lead.id, actorId: req.ctx.userId, type: 'lead_converted', channelId: lead.sourceChannelId, ownerId: lead.ownerId, meta: { dealId: d.id } }),
    ],
  });
  return { deal, leadId: lead.id };
}, { status: 201 }));

export const handler = router.handle;
