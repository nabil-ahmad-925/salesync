import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { dealRepo, leadRepo, orgRepo, contactRepo, pipelineRepo, searchPk, stageSk, userRepo } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { bump, diffChanges, eventItem, transact, type TxItem } from '../../shared/db/tx';
import { listChildIds, syncRelations } from '../../shared/db/relations';
import { newId, nowIso, normalize, round2 } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { resolveFilter } from '../../shared/http/with-saved-filter';
import { assertCanDelete } from '../../shared/http/permissions';
import { badRequest, conflict, notFound } from '../../shared/http/errors';
import { CreateDealInput, UpdateDealInput, MoveDealInput, LostDealInput, SetProductsInput, type Deal } from '../../shared/types/deal';
import { CreatePipelineInput, Pipeline, PutStagesInput, ReorderPipelinesInput, UpdatePipelineInput, type Stage } from '../../shared/types/pipeline';
import {
  countDealsInStage, createDeal, dealCounter, dealParents, getPipeline, listPipelines, moveDeal, pipelineStages, productsTotal, stageDelete, stagePut,
} from '../../shared/domain/deals';

const router = createRouter();
const FILTERS = { ownerId: 'ownerId', labelId: 'labelIds', sourceChannelId: 'sourceChannelId', status: 'status' };

                         
interface Totals { count: number; byCurrency: Record<string, number> }
async function stageTotals(partition: string): Promise<Totals> {
  const totals: Totals = { count: 0, byCurrency: {} };
  let start: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(new QueryCommand({
      TableName: tables.deals, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p', ExpressionAttributeValues: { ':p': partition },
      ProjectionExpression: '#v', ExpressionAttributeNames: { '#v': 'value' }, ExclusiveStartKey: start,
    }));
    for (const i of res.Items ?? []) {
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
      stageTotals(partition),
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
  if (q && q.length >= 2) return dealRepo.query({ ...base, index: 'GSI5', pk: searchPk('DEAL', q), skBegins: normalize(q), forward: true });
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
router.post('/deals', withAuth('deals:write', CreateDealInput, (req, body) => createDeal({ input: body, actorId: req.ctx.userId }), { status: 201 }));

router.get('/deals/{id}', withAuth('deals:read', NoBody, async (req) => {
  const deal = await dealRepo.require(req.params.id!, 'deal');
  const [contact, organization, participants, owner, originLead, pipeline] = await Promise.all([
    deal.contactId ? contactRepo.get(deal.contactId) : null, deal.organizationId ? orgRepo.get(deal.organizationId) : null,
    contactRepo.getMany(deal.participantIds), userRepo.get(deal.ownerId), deal.originLeadId ? leadRepo.get(deal.originLeadId) : null,
    getPipeline(deal.pipelineId).catch(() => null),
  ]);
  return { ...deal, contact, organization, participants, owner: owner && { id: owner.id, name: owner.name }, originLead: originLead && { id: originLead.id, title: originLead.title }, pipeline };
}));

router.patch('/deals/{id}', withAuth('deals:write', UpdateDealInput, async (req, body) => {
  const existing = await dealRepo.require(req.params.id!, 'deal');
  const { version, ...patch } = body;
  const contact = patch.contactId ? await contactRepo.get(patch.contactId) : null;
  if (patch.contactId && !contact) throw notFound('contact');
  if (patch.organizationId && !(await orgRepo.get(patch.organizationId))) throw notFound('organization');
  if (patch.participantIds) patch.participantIds = patch.participantIds.filter((id) => id !== (patch.contactId ?? existing.contactId));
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

router.post('/deals/{id}/move', withAuth('deals:write', MoveDealInput, async (req, body) =>
  moveDeal(await dealRepo.require(req.params.id!, 'deal'), body.stageId, req.ctx.userId, body.pipelineId)));

                                                                                                        
async function setStatus(req: { params: Record<string, string>; ctx: { userId: string } }, to: 'won' | 'lost' | 'open', reason?: string) {
  const deal = await dealRepo.require(req.params.id!, 'deal');
  if (deal.status === to) return deal;
  if (to !== 'open' && deal.status !== 'open') throw conflict(`This deal is already ${deal.status}`);
  const now = nowIso();
  const patch = to === 'won' ? { status: 'won', wonAt: now, lostAt: null, lostReason: null }
    : to === 'lost' ? { status: 'lost', lostAt: now, lostReason: reason ?? null, wonAt: null }
      : { status: 'open', wonAt: null, lostAt: null, lostReason: null, stageChangedAt: now };
  const { item, next } = dealRepo.buildUpdate(deal, patch);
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
router.post('/deals/{id}/won', withAuth('deals:write', NoBody, (req) => setStatus(req, 'won')));
router.post('/deals/{id}/lost', withAuth('deals:write', LostDealInput, (req, body) => setStatus(req, 'lost', body.reason)));
router.post('/deals/{id}/reopen', withAuth('deals:write', NoBody, (req) => setStatus(req, 'open')));

router.put('/deals/{id}/products', withAuth('deals:write', SetProductsInput, async (req, body) => {
  const deal = await dealRepo.require(req.params.id!, 'deal');
  const patch: Record<string, unknown> = { products: body.products };
  if (body.products.length) patch.value = productsTotal(body.products, deal.value.currency);
  const { item, next } = dealRepo.buildUpdate(deal, patch);
  await transact([item, eventItem({ entityType: 'deal', entityId: deal.id, actorId: req.ctx.userId, type: 'updated', channelId: deal.sourceChannelId, ownerId: deal.ownerId, pipelineId: deal.pipelineId, changes: diffChanges(deal, next, ['value', 'products']) })]);
  return next;
}));

                             
router.get('/pipelines', withAuth('pipelines:read', NoBody, async () => ({ items: await listPipelines() })));
router.post('/pipelines', withAuth('pipelines:manage', CreatePipelineInput, async (req, body) => {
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

router.patch('/pipelines/{id}', withAuth('pipelines:manage', UpdatePipelineInput, async (req, body) => {
  const existing = await pipelineRepo.require(req.params.id!, 'pipeline');
  const { item, next } = pipelineRepo.buildUpdate(existing, body);
  await transact([item]);
  return { ...next, stages: await pipelineStages(existing.id) };
}));
router.delete('/pipelines/{id}', withAuth('pipelines:manage', NoBody, async (req) => {
  const { stages, ...pipeline } = await getPipeline(req.params.id!);
  for (const s of stages) if ((await countDealsInStage(pipeline.id, s.id)) > 0) throw conflict(`Stage "${s.name}" still holds deals. Move them first`);
  for (const status of ['won', 'lost']) {
    const res = await doc.send(new QueryCommand({ TableName: tables.deals, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p', ExpressionAttributeValues: { ':p': `DEAL#CLOSED#${pipeline.id}#${status}` }, Select: 'COUNT', Limit: 1 }));
    if ((res.Count ?? 0) > 0) throw conflict(`This pipeline still has ${status} deals`);
  }
  await transact([pipelineRepo.buildSoftDelete(pipeline), ...stages.map(stageDelete)]);
  return { ok: true };
}));

router.post('/pipelines/reorder', withAuth('pipelines:manage', ReorderPipelinesInput, async (req, body) => {
  const items: TxItem[] = [];
  for (const [order, id] of body.ids.entries()) {
    const p = await pipelineRepo.require(id, 'pipeline');
    items.push(pipelineRepo.buildUpdate(p, { order }).item);
  }
  await transact(items);
  return { items: await listPipelines() };
}));

   
                                                                                                
                                                                                   
   
router.put('/pipelines/{id}/stages', withAuth('pipelines:manage', PutStagesInput, async (req, body) => {
  const { stages: current, ...pipeline } = await getPipeline(req.params.id!);
  const currentById = new Map(current.map((s) => [s.id, s]));
  for (const s of body.stages) if (s.id && !currentById.has(s.id)) throw badRequest(`Unknown stage ${s.id}`);
  const next: Stage[] = body.stages.map((s, order) => ({ id: s.id ?? newId(), pipelineId: pipeline.id, name: s.name, order, probability: s.probability, rottenAfterDays: s.rottenAfterDays }));
  const kept = new Set(next.map((s) => s.id));
  const removed = current.filter((s) => !kept.has(s.id));
  for (const gone of removed) {
    if ((await countDealsInStage(pipeline.id, gone.id)) === 0) continue;
    const target = body.moveDealsTo?.[gone.id];
    if (!target || !kept.has(target)) throw conflict(`Stage "${gone.name}" still holds deals. Move them to another stage of this pipeline first`);
    let cursor: string | undefined;
    do {
      const page = await dealRepo.query({ index: 'GSI4', pk: `DEAL#STAGE#${pipeline.id}#${gone.id}`, limit: 100, cursor });
      for (const d of page.items) await moveDeal(d, target, req.ctx.userId);
      cursor = page.nextCursor;
    } while (cursor);
  }
                                                                                                                
  const nextKeys = new Set(next.map((s) => stageSk(s)));
  await transact([...current.filter((s) => !nextKeys.has(stageSk(s))).map(stageDelete), ...next.map(stagePut)]);
  return { ...pipeline, stages: next };
}));

export const handler = router.handle;
