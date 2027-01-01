import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { dealRepo, leadRepo, orgRepo, contactRepo, pipelineRepo, channelRepo, searchPk, stageSk, userRepo } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { bump, diffChanges, eventItem, transact, type TxItem } from '../../shared/db/tx';
import { listChildIds, syncRelations } from '../../shared/db/relations';
import { newId, nowIso, normalize, round2, searchPrefix } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { resolveFilter } from '../../shared/http/with-saved-filter';
import { assertCanDelete } from '../../shared/http/permissions';
import { visible } from '../../shared/http/visible';
import { badRequest, conflict, notFound } from '../../shared/http/errors';
import { CreateDealInput, UpdateDealInput, MoveDealInput, LostDealInput, StatusInput, Deal } from '../../shared/types/deal';
import { CreatePipelineInput, Pipeline, PutStagesInput, ReorderPipelinesInput, UpdatePipelineInput, type Stage } from '../../shared/types/pipeline';
import {
  assertChannel, assertDealRefs, assertUniqueStageNames, countDealsInStage, createDeal, dealCounter, dealParents, getPipeline, listPipelines, moveDeal, pipelineStages, putStages, stageDelete, stagePut,
} from '../../shared/domain/deals';

const router = createRouter();
const FILTERS = { ownerId: 'ownerId', labelId: 'labelIds', sourceChannelId: 'sourceChannelId', status: 'status' };

                         
interface Totals { count: number; byCurrency: Record<string, number> }

async function stageTotals(partition: string, filter?: (item: Deal) => boolean): Promise<Totals> {
  const totals: Totals = { count: 0, byCurrency: {} };
  let start: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(new QueryCommand(filter
      ? { TableName: tables.deals, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p', ExpressionAttributeValues: { ':p': partition }, ExclusiveStartKey: start }
      : {
        TableName: tables.deals, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p', ExpressionAttributeValues: { ':p': partition },
        ProjectionExpression: '#v', ExpressionAttributeNames: { '#v': 'value' }, ExclusiveStartKey: start,
      }));
    for (const i of res.Items ?? []) {
      if (filter && !filter(Deal.parse(i))) continue;
      const v = i.value as { amount: number; currency: string };
      totals.count++; totals.byCurrency[v.currency] = round2((totals.byCurrency[v.currency] ?? 0) + v.amount);
    }
    start = res.LastEvaluatedKey;
  } while (start);
  return totals;
}

async function decorate(deals: Deal[], stages: Stage[]) {
  const [orgs, users] = await Promise.all([
    orgRepo.getMany(deals.flatMap((d) => (d.organizationId ? [d.organizationId] : []))),
    userRepo.getMany(deals.map((d) => d.ownerId)),
  ]);
  const orgById = new Map(orgs.map((o) => [o.id, o]));
  const userById = new Map(users.map((u) => [u.id, u]));
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const now = Date.now();
  return deals.map((d) => {
    const days = stageById.get(d.stageId)?.rottenAfterDays;
    return {
      ...d,
      organization: d.organizationId && orgById.get(d.organizationId) ? { id: d.organizationId, name: orgById.get(d.organizationId)!.name } : null,
      owner: userById.get(d.ownerId) ? { id: d.ownerId, name: userById.get(d.ownerId)!.name, avatarUrl: userById.get(d.ownerId)!.avatarUrl } : null,
      rotten: !!days && d.status === 'open' && now - Date.parse(d.stageChangedAt) > days * 86_400_000,
      activityWarning: d.status === 'open' && (!d.nextActivityAt || Date.parse(d.nextActivityAt) < now),
    };
  });
}

                                                                                                       
router.get('/deals/board', withAuth('deals:read', NoBody, async (req) => {
  const pipelineId = req.query.pipelineId;
  if (!pipelineId) throw badRequest('pipelineId is required');
  const { stages, ...pipeline } = await getPipeline(pipelineId);
  const limit = pageLimit(req.query);
  const filter = await resolveFilter<Deal>(req, FILTERS);
  const stageFilter = req.query.stageId;
  const columns = await Promise.all(stages.filter((s) => !stageFilter || s.id === stageFilter).map(async (stage) => {
    const partition = `DEAL#STAGE#${pipelineId}#${stage.id}`;
    const [page, totals] = await Promise.all([
      dealRepo.query({ index: 'GSI4', pk: partition, limit, cursor: stageFilter ? req.query.cursor : undefined, filter, forward: false }),
      stageTotals(partition, filter),
    ]);
    return { stage, deals: await decorate(page.items, stages), nextCursor: page.nextCursor, totals };
  }));
  let closed: Record<string, unknown> | undefined;
  if (req.query.showClosed === 'true') {
    closed = {};
    for (const status of ['won', 'lost'] as const) {
      const page = await dealRepo.query({ index: 'GSI4', pk: `DEAL#CLOSED#${pipelineId}#${status}`, limit, filter, forward: false });
      closed[status] = { deals: await decorate(page.items, stages), nextCursor: page.nextCursor };
    }
  }
  return { pipeline: { ...pipeline, stages }, columns, closed };
}));

                         
router.get('/deals', withAuth('deals:read', NoBody, async (req) => {
  const filter = await resolveFilter<Deal>(req, FILTERS);
  const base = { limit: pageLimit(req.query), cursor: req.query.cursor, filter, forward: req.query.sort === 'asc' } as const;
  if (req.query.linkType && !req.query.contactId) throw badRequest('linkType can only be used with contactId');
  const linkType = req.query.linkType ?? 'all';
  if (req.query.contactId && !['all', 'direct', 'participant'].includes(linkType)) throw badRequest('linkType must be all, direct, or participant');
  const q = req.query.q?.trim();
  if (q && q.length >= 2) return dealRepo.query({ ...base, index: 'GSI5', pk: searchPk('DEAL', q), skBegins: searchPrefix(q), forward: true });
  const parent = req.query.contactId ? { type: 'CONTACT' as const, id: req.query.contactId } : req.query.organizationId ? { type: 'ORG' as const, id: req.query.organizationId } : null;
  if (parent) {
    const ids = await listChildIds(parent, 'DEAL#', { limit: base.limit, cursor: base.cursor });
    const deals = await dealRepo.getMany(ids.items);
    const linked = req.query.contactId ? deals.flatMap((deal) => {
      const linkedBy: 'direct' | 'participant' | null = deal.contactId === req.query.contactId ? 'direct' : deal.participantIds.includes(req.query.contactId!) ? 'participant' : null;
      if (!linkedBy || (linkType !== 'all' && linkedBy !== linkType) || (filter && !filter(deal))) return [];
      return [{ ...deal, linkedBy }];
    }) : (filter ? deals.filter(filter) : deals);
    linked.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (!req.query.contactId) return { items: linked, nextCursor: ids.nextCursor };

    const [organizations, contacts, owners] = await Promise.all([
      orgRepo.getMany([...new Set(linked.map((deal) => deal.organizationId).filter((id): id is string => !!id))]),
      contactRepo.getMany([...new Set([req.query.contactId!, ...linked.map((deal) => deal.contactId).filter((id): id is string => !!id)])]),
      userRepo.getMany([...new Set(linked.map((deal) => deal.ownerId))]),
    ]);
    const orgById = new Map(organizations.map((org) => [org.id, org]));
    const contactById = new Map(contacts.map((contact) => [contact.id, contact]));
    const ownerById = new Map(owners.map((owner) => [owner.id, owner]));
    return {
      items: linked.map((deal) => ({
        ...deal,
        organization: deal.organizationId ? (() => { const org = orgById.get(deal.organizationId!); return org ? { id: org.id, name: org.name } : null; })() : null,
        contactPerson: (() => { const contact = contactById.get(req.query.contactId!); return contact ? { id: contact.id, name: contact.name } : null; })(),
        owner: (() => { const owner = ownerById.get(deal.ownerId); return owner ? { id: owner.id, name: owner.name } : null; })(),
      })),
      nextCursor: ids.nextCursor,
    };
  }
  if (req.query.mine === 'true') return dealRepo.query({ ...base, index: 'GSI1', pk: `OWNER#${req.ctx.userId}#DEAL` });
  if (req.query.pipelineId && req.query.stageId) return dealRepo.query({ ...base, index: 'GSI4', pk: `DEAL#STAGE#${req.query.pipelineId}#${req.query.stageId}` });
  return dealRepo.query({ ...base, index: 'GSI2', pk: 'TYPE#DEAL' });
}));
router.post('/deals', withAuth('deals:create', CreateDealInput, (req, body) => createDeal({ input: body, actorId: req.ctx.userId }), { status: 201 }));

router.get('/deals/{id}', withAuth('deals:read', NoBody, async (req) => {
  const deal = await dealRepo.require(req.params.id!, 'deal');
  const [contact, organization, participants, owner, originLead, pipeline] = await Promise.all([
    deal.contactId ? contactRepo.get(deal.contactId) : null, deal.organizationId ? orgRepo.get(deal.organizationId) : null,
    contactRepo.getMany(deal.participantIds), userRepo.get(deal.ownerId), deal.originLeadId ? leadRepo.get(deal.originLeadId) : null,
    getPipeline(deal.pipelineId).catch(() => null),
  ]);
  return { ...deal, contact: visible(req, 'contacts', contact), organization: visible(req, 'organizations', organization), participants: participants.map((p) => visible(req, 'contacts', p)), owner: owner && { id: owner.id, name: owner.name }, originLead: originLead && { id: originLead.id, title: originLead.title }, pipeline };
}));

router.patch('/deals/{id}', withAuth('deals:update', UpdateDealInput, async (req, body) => {
  const existing = await dealRepo.require(req.params.id!, 'deal');
  const { version, ...patch } = body;
  const contact = patch.contactId ? await contactRepo.get(patch.contactId) : null;
  if (patch.contactId && !contact) throw notFound('contact');
  if (patch.organizationId && !(await orgRepo.get(patch.organizationId))) throw notFound('organization');
  if (patch.sourceChannelId && !(await channelRepo.get(patch.sourceChannelId))) throw badRequest('Unknown sourceChannelId');
  await assertDealRefs(patch);
  // The primary contact is never also a participant, including when only contactId changes and the old participant list must be re-filtered.
  const primaryId = patch.contactId !== undefined ? patch.contactId : existing.contactId;
  const participants = patch.participantIds ?? (patch.contactId ? existing.participantIds : undefined);
  if (participants) patch.participantIds = participants.filter((id) => id !== primaryId);
  const { item, next } = dealRepo.buildUpdate(existing, patch, { expectedVersion: version });
  const items: TxItem[] = [item];
  if (patch.contactId !== undefined || patch.participantIds !== undefined || patch.organizationId !== undefined) {
    items.push(...(await syncRelations(`DEAL#${existing.id}`, dealParents(next))));
    const counter = dealCounter(existing.status);
    if (existing.contactId !== next.contactId) {
      if (existing.contactId) items.push(bump(`CONTACT#${existing.contactId}`, { [counter]: -1 }));
      if (next.contactId) items.push(bump(`CONTACT#${next.contactId}`, { [counter]: 1 }));
    }
    if (existing.organizationId !== next.organizationId) {
      if (existing.organizationId) items.push(bump(`ORG#${existing.organizationId}`, { [counter]: -1 }));
      if (next.organizationId) items.push(bump(`ORG#${next.organizationId}`, { [counter]: 1 }));
    }
  }
  const changes = diffChanges(existing, next, ['title', 'value', 'ownerId', 'labelIds', 'contactId', 'participantIds', 'organizationId', 'expectedCloseDate', 'sourceChannelId', 'sourceChannelRef', 'followerIds']);
  if (changes.length) items.push(eventItem({ entityType: 'deal', entityId: existing.id, actorId: req.ctx.userId, type: 'updated', channelId: next.sourceChannelId, ownerId: next.ownerId, pipelineId: next.pipelineId, changes }));
  await transact(items);
  return next;
}));

router.delete('/deals/{id}', withAuth('deals:read', NoBody, async (req) => {
  const deal = await dealRepo.require(req.params.id!, 'deal');
  assertCanDelete(req, 'deals', deal.ownerId);
  const counter = dealCounter(deal.status);
  await transact([
    dealRepo.buildSoftDelete(deal), ...(await syncRelations(`DEAL#${deal.id}`, [])),
    ...(deal.contactId ? [bump(`CONTACT#${deal.contactId}`, { [counter]: -1 })] : []),
    ...(deal.organizationId ? [bump(`ORG#${deal.organizationId}`, { [counter]: -1 })] : []),
    eventItem({ entityType: 'deal', entityId: deal.id, actorId: req.ctx.userId, type: 'deleted', channelId: deal.sourceChannelId, ownerId: deal.ownerId, pipelineId: deal.pipelineId }),
  ]);
  return { ok: true };
}));

router.post('/deals/{id}/move', withAuth('deals:update', MoveDealInput, async (req, body) =>
  moveDeal(await dealRepo.require(req.params.id!, 'deal'), body.stageId, req.ctx.userId, body.pipelineId, body.version)));

async function setStatus(req: { params: Record<string, string>; ctx: { userId: string } }, to: 'won' | 'lost' | 'open', reason?: string, expectedVersion?: number) {
  const deal = await dealRepo.require(req.params.id!, 'deal');
  if (deal.status === to) return deal;
  if (to !== 'open' && deal.status !== 'open') throw conflict(`This deal is already ${deal.status}`);
  const now = nowIso();
  const patch = to === 'won' ? { status: 'won', wonAt: now, lostAt: null, lostReason: null }
    : to === 'lost' ? { status: 'lost', lostAt: now, lostReason: reason ?? null, wonAt: null }
      : { status: 'open', wonAt: null, lostAt: null, lostReason: null, stageChangedAt: now };
  const { item, next } = dealRepo.buildUpdate(deal, patch, { expectedVersion });
  const from = dealCounter(deal.status); const into = dealCounter(next.status);
  const move = from === into ? [] : [{ [from]: -1, [into]: 1 }];
  const type = to === 'won' ? 'deal_won' : to === 'lost' ? 'deal_lost' : 'status_changed';
  await transact([
    item,
    ...move.flatMap((d) => [...(deal.contactId ? [bump(`CONTACT#${deal.contactId}`, d)] : []), ...(deal.organizationId ? [bump(`ORG#${deal.organizationId}`, d)] : [])]),
    eventItem({
      entityType: 'deal', entityId: deal.id, actorId: req.ctx.userId, type, channelId: deal.sourceChannelId, ownerId: deal.ownerId, pipelineId: deal.pipelineId,
      changes: [{ field: 'status', from: deal.status, to }], meta: { value: deal.value.amount, title: deal.title, ...(reason ? { reason } : {}) },
    }),
  ]);
  return next;
}
router.post('/deals/{id}/won', withAuth('deals:update', StatusInput, (req, body) => setStatus(req, 'won', undefined, body.version)));
router.post('/deals/{id}/lost', withAuth('deals:update', LostDealInput, (req, body) => setStatus(req, 'lost', body.reason, body.version)));
router.post('/deals/{id}/reopen', withAuth('deals:update', StatusInput, (req, body) => setStatus(req, 'open', undefined, body.version)));

                             
router.get('/pipelines', withAuth(null, NoBody, async () => ({ items: await listPipelines() })));
router.post('/pipelines', withAuth('pipelines:create', CreatePipelineInput, async (req, body) => {
  await assertChannel(body.defaultChannelId);
  assertUniqueStageNames((body.stages ?? []).map((s) => s.name));
  const existing = await pipelineRepo.query({ index: 'GSI2', pk: 'TYPE#PIPELINE', limit: 100 });
  const now = nowIso();
  const pipeline = Pipeline.parse({
    id: newId(), name: body.name, order: existing.items.length ? Math.max(...existing.items.map((p) => p.order)) + 1 : 0,
    isVisible: body.isVisible, defaultChannelId: body.defaultChannelId, dealProbabilityEnabled: body.dealProbabilityEnabled,
    createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  });
  const defs = body.stages?.length ? body.stages : [{ name: 'Qualified' }, { name: 'Proposal made' }, { name: 'Negotiations' }];
  const stages: Stage[] = defs.map((s, order) => ({ id: newId(), pipelineId: pipeline.id, name: s.name, order, probability: s.probability ?? 100, rottenAfterDays: s.rottenAfterDays ?? null }));
  await transact([pipelineRepo.buildPut(pipeline), ...stages.map(stagePut)]);
  return { ...pipeline, stages };
}, { status: 201 }));

router.patch('/pipelines/{id}', withAuth('pipelines:update', UpdatePipelineInput, async (req, body) => {
  const existing = await pipelineRepo.require(req.params.id!, 'pipeline');
  await assertChannel(body.defaultChannelId);
  const { item, next } = pipelineRepo.buildUpdate(existing, body);
  await transact([item]);
  return { ...next, stages: await pipelineStages(existing.id) };
}));
router.delete('/pipelines/{id}', withAuth('pipelines:delete', NoBody, async (req) => {
  const { stages, ...pipeline } = await getPipeline(req.params.id!);
  for (const s of stages) if ((await countDealsInStage(pipeline.id, s.id)) > 0) throw conflict(`Stage "${s.name}" still holds deals. Move them first`);
  for (const status of ['won', 'lost']) {
    const res = await doc.send(new QueryCommand({ TableName: tables.deals, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p', ExpressionAttributeValues: { ':p': `DEAL#CLOSED#${pipeline.id}#${status}` }, Select: 'COUNT', Limit: 1 }));
    if ((res.Count ?? 0) > 0) throw conflict(`This pipeline still has ${status} deals`);
  }
  await transact([pipelineRepo.buildSoftDelete(pipeline), ...stages.map(stageDelete)]);
  return { ok: true };
}));

router.post('/pipelines/reorder', withAuth('pipelines:update', ReorderPipelinesInput, async (req, body) => {
  if (new Set(body.ids).size !== body.ids.length) throw badRequest('ids contains duplicates');
  const items: TxItem[] = [];
  if (body.ids.length) {
    // Listed pipelines come first in the given order; any not listed keep their relative order after them, so orders stay unique and contiguous.
    const all = (await pipelineRepo.query({ index: 'GSI2', pk: 'TYPE#PIPELINE', limit: 100 })).items;
    const listed = await Promise.all(body.ids.map((id) => pipelineRepo.require(id, 'pipeline')));
    const rest = all.filter((p) => !body.ids.includes(p.id)).sort((a, b) => a.order - b.order);
    for (const [order, p] of [...listed, ...rest].entries()) if (p.order !== order || body.ids.includes(p.id)) items.push(pipelineRepo.buildUpdate(p, { order }).item);
  }
  await transact(items);
  return { items: await listPipelines() };
}));

   
                                                                                                
                                                                                   
   

router.put('/pipelines/{id}/stages', withAuth('pipelines:update', PutStagesInput, async (req, body) => {
  const { stages: current, ...pipeline } = await getPipeline(req.params.id!);
  const result = await putStages({ pipelineId: pipeline.id, current, desired: body.stages, moveDealsTo: body.moveDealsTo, actorId: req.ctx.userId });
  if (result.status === 'pending') {
    return {
      ...pipeline, stages: result.stages, status: 'pending',
      message: `Moved ${result.movedCount} of ${(result.movedCount ?? 0) + (result.remainingCount ?? 0)} deals out of the removed stage(s) so far. The stage list was not changed yet because the remaining moves did not fit in one transaction. Retry this request to resume.`,
      pendingStageIds: result.pendingStageIds,
    };
  }
  return { ...pipeline, stages: result.stages, status: 'complete' };
}));

export const handler = router.handle;
