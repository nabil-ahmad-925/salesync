import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { dealRepo, dealStatePk, orgRepo, pipelineRepo, contactRepo, stageSk, channelRepo, userRepo } from '../db/repos';
import { relPuts, type Parent } from '../db/relations';
import { bump, eventItem, transact, type TxItem } from '../db/tx';
import { newId, nowIso } from '../db/util';
import { badRequest, conflict, notFound } from '../http/errors';
import { Pipeline, Stage } from '../types/pipeline';
import type { Deal, CreateDealInput } from '../types/deal';

export interface PipelineWithStages extends Pipeline { stages: Stage[] }

export async function pipelineStages(pipelineId: string): Promise<Stage[]> {
  const res = await doc.send(new QueryCommand({
    TableName: tables.pipelines, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :s)',
    ExpressionAttributeValues: { ':pk': `PIPELINE#${pipelineId}`, ':s': 'STAGE#' },
  }));
  return (res.Items ?? []).map((i) => Stage.parse(i)).sort((a, b) => a.order - b.order);
}
export async function getPipeline(id: string): Promise<PipelineWithStages> {
  const pipeline = await pipelineRepo.get(id);
  if (!pipeline) throw notFound('pipeline');
  return { ...pipeline, stages: await pipelineStages(id) };
}
export async function listPipelines(): Promise<PipelineWithStages[]> {
  const page = await pipelineRepo.query({ index: 'GSI2', pk: 'TYPE#PIPELINE', limit: 100 });
  return Promise.all(page.items.map(async (p) => ({ ...p, stages: await pipelineStages(p.id) })));
}

export const stagePut = (s: Stage): TxItem => ({
  Put: { TableName: tables.pipelines, Item: { PK: `PIPELINE#${s.pipelineId}`, SK: stageSk(s), ...s, entityType: 'Stage', schemaVersion: 1 } },
});
export const stageDelete = (s: Stage): TxItem => ({ Delete: { TableName: tables.pipelines, Key: { PK: `PIPELINE#${s.pipelineId}`, SK: stageSk(s) } } });

export async function countDealsInStage(pipelineId: string, stageId: string): Promise<number> {
  const res = await doc.send(new QueryCommand({
    TableName: tables.deals, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p',
    ExpressionAttributeValues: { ':p': `DEAL#STAGE#${pipelineId}#${stageId}` }, Select: 'COUNT', Limit: 1000,
  }));
  return res.Count ?? 0;
}
export const dealParents = (d: Pick<Deal, 'contactId' | 'participantIds' | 'organizationId' | 'originLeadId'>): Parent[] => [
  ...(d.contactId ? [{ type: 'CONTACT' as const, id: d.contactId }] : []),
  ...d.participantIds.map((id) => ({ type: 'CONTACT' as const, id })),
  ...(d.organizationId ? [{ type: 'ORG' as const, id: d.organizationId }] : []),
  ...(d.originLeadId ? [{ type: 'LEAD' as const, id: d.originLeadId }] : []),
];
                                                                          
export const dealCounter = (status: Deal['status']) => (status === 'open' ? 'openDealsCount' : 'closedDealsCount');

/** Rejects references to owners, followers or participant contacts that do not exist. */
export async function assertDealRefs(i: { ownerId?: string | null; participantIds?: string[]; followerIds?: string[] }): Promise<void> {
  if (i.ownerId && !(await userRepo.get(i.ownerId))) throw notFound('owner');
  const people = [...new Set(i.participantIds ?? [])];
  if (people.length && (await contactRepo.getMany(people)).length !== people.length) throw notFound('participant contact');
  const followers = [...new Set(i.followerIds ?? [])];
  if (followers.length && (await userRepo.getMany(followers)).length !== followers.length) throw notFound('follower');
}
/** Pipeline default channel must exist. */
export async function assertChannel(id: string | null | undefined): Promise<void> {
  if (id && !(await channelRepo.get(id))) throw badRequest('Unknown channel id');
}
/** Stage names must be unique inside a pipeline (case-insensitive). */
export function assertUniqueStageNames(names: string[]): void {
  const seen = new Set<string>();
  for (const n of names) { const k = n.trim().toLowerCase(); if (seen.has(k)) throw badRequest(`Duplicate stage name "${n}"`); seen.add(k); }
}

export interface NewDeal {
  input: CreateDealInput; actorId: string; originLeadId?: string | null; extra?: (deal: Deal) => TxItem[];
}
                                                                                               
export async function createDeal({ input, actorId, originLeadId = null, extra }: NewDeal): Promise<Deal> {
  const { stages, ...pipeline } = await getPipeline(input.pipelineId);
  if (!stages.some((s) => s.id === input.stageId)) throw badRequest('stageId does not belong to that pipeline');
  const contact = input.contactId ? await contactRepo.get(input.contactId) : null;
  if (input.contactId && !contact) throw notFound('contact');
  const organizationId = input.organizationId ?? contact?.organizationId ?? null;
  if (organizationId && !(await orgRepo.get(organizationId))) throw notFound('organization');
  if (input.sourceChannelId && !(await channelRepo.get(input.sourceChannelId))) throw badRequest('Unknown sourceChannelId');
  await assertDealRefs(input);
  const now = nowIso();
  const deal: Deal = {
    id: newId(), title: input.title, value: input.value ?? { amount: 0, currency: 'USD' }, pipelineId: input.pipelineId, stageId: input.stageId,
    stageChangedAt: now, status: 'open', wonAt: null, lostAt: null, lostReason: null, ownerId: input.ownerId ?? actorId,
    followerIds: input.followerIds ?? [], labelIds: input.labelIds ?? [], contactId: input.contactId ?? null,
    participantIds: (input.participantIds ?? []).filter((id) => id !== input.contactId), organizationId,
    expectedCloseDate: input.expectedCloseDate ?? null, probability: input.probability ?? null, originLeadId, sourceOrigin: input.sourceOrigin ?? 'manual',
    sourceChannelId: input.sourceChannelId ?? pipeline.defaultChannelId ?? null, sourceChannelRef: input.sourceChannelRef ?? null,
    totalActivities: 0, doneActivities: 0, undoneActivities: 0,
    lastActivityAt: null, nextActivityAt: null, emailMessagesCount: 0, version: 0,
    createdAt: now, updatedAt: now, createdBy: actorId, deletedAt: null,
  };
  const items: TxItem[] = [
    dealRepo.buildPut(deal), ...relPuts(`DEAL#${deal.id}`, dealParents(deal)),
    ...(deal.contactId ? [bump(`CONTACT#${deal.contactId}`, { openDealsCount: 1 })] : []),
    ...(deal.organizationId ? [bump(`ORG#${deal.organizationId}`, { openDealsCount: 1 })] : []),
    eventItem({ entityType: 'deal', entityId: deal.id, actorId, type: 'deal_created', channelId: deal.sourceChannelId, ownerId: deal.ownerId, pipelineId: deal.pipelineId, meta: { title: deal.title, value: deal.value.amount } }),
    ...(extra ? extra(deal) : []),
  ];
  await transact(items);
  return deal;
}
export { dealStatePk };

export function buildMoveDealTx(deal: Deal, stageId: string, actorId: string, pipelineId = deal.pipelineId, expectedVersion?: number): { items: TxItem[]; next: Deal } {
  const now = nowIso();
  const { item, next } = dealRepo.buildUpdate(deal, { stageId, pipelineId, stageChangedAt: now }, { expectedVersion });
  const items: TxItem[] = [item, eventItem({
    entityType: 'deal', entityId: deal.id, actorId, type: 'stage_changed', channelId: deal.sourceChannelId, ownerId: deal.ownerId, pipelineId,
    changes: [{ field: 'stageId', from: deal.stageId, to: stageId }, ...(pipelineId !== deal.pipelineId ? [{ field: 'pipelineId', from: deal.pipelineId, to: pipelineId }] : [])],
  })];
  return { items, next };
}

export async function moveDeal(deal: Deal, stageId: string, actorId: string, pipelineId = deal.pipelineId, expectedVersion?: number): Promise<Deal> {
  if (deal.status !== 'open') throw badRequest('Only open deals can be moved. Reopen the deal first');
  const stages = await pipelineStages(pipelineId);
  if (!stages.some((s) => s.id === stageId)) throw badRequest('stageId does not belong to that pipeline');
  const { items, next } = buildMoveDealTx(deal, stageId, actorId, pipelineId, expectedVersion);
  await transact(items);
  return next;
}

export const MAX_TX_ITEMS = 100;

const DEALS_PER_BATCH = Math.floor((MAX_TX_ITEMS - 10) / 2);

export interface PutStagesArgs {
  pipelineId: string;
  current: Stage[];
  desired: { id?: string; name: string; probability: number; rottenAfterDays: number | null }[];
  moveDealsTo?: Record<string, string>;
  actorId: string;
}
export interface PutStagesResult { status: 'complete' | 'pending'; stages: Stage[]; pendingStageIds?: string[]; movedCount?: number; remainingCount?: number }

export async function putStages({ pipelineId, current, desired, moveDealsTo, actorId }: PutStagesArgs): Promise<PutStagesResult> {
  const currentById = new Map(current.map((s) => [s.id, s]));
  for (const s of desired) if (s.id && !currentById.has(s.id)) throw badRequest(`Unknown stage ${s.id}`);
  const ids = desired.flatMap((s) => (s.id ? [s.id] : []));
  if (new Set(ids).size !== ids.length) throw badRequest('The same stage id appears more than once');
  assertUniqueStageNames(desired.map((s) => s.name));
  const next: Stage[] = desired.map((s, order) => ({ id: s.id ?? newId(), pipelineId, name: s.name, order, probability: s.probability, rottenAfterDays: s.rottenAfterDays }));
  const kept = new Set(next.map((s) => s.id));
  const removed = current.filter((s) => !kept.has(s.id));

  const plans: { from: string; target: string }[] = [];
  for (const gone of removed) {
    const count = await countDealsInStage(pipelineId, gone.id);
    if (count === 0) continue;
    const target = moveDealsTo?.[gone.id];
    if (!target || !kept.has(target)) throw conflict(`Stage "${gone.name}" still holds deals. Move them to another stage of this pipeline first`);
    plans.push({ from: gone.id, target });
  }

  const nextKeys = new Set(next.map((s) => stageSk(s)));
  const stageItems: TxItem[] = [...current.filter((s) => !nextKeys.has(stageSk(s))).map(stageDelete), ...next.map(stagePut)];

  if (plans.length === 0) {

    await transact(stageItems);
    return { status: 'complete', stages: next };
  }

  let totalDeals = 0;
  for (const plan of plans) totalDeals += await countDealsInStage(pipelineId, plan.from);
  const fitsOneTransaction = totalDeals * 2 + stageItems.length <= MAX_TX_ITEMS;

  if (fitsOneTransaction) {
    const moveItems: TxItem[] = [];
    let overBudget = false;
    for (const plan of plans) {
      let cursor: string | undefined;
      do {
        const page = await dealRepo.query({ index: 'GSI4', pk: `DEAL#STAGE#${pipelineId}#${plan.from}`, limit: 100, cursor });
        for (const d of page.items) moveItems.push(...buildMoveDealTx(d, plan.target, actorId, pipelineId).items);
        cursor = page.nextCursor;
      } while (cursor);
    }
    overBudget = moveItems.length + stageItems.length > MAX_TX_ITEMS;

    if (!overBudget) {
      await transact([...moveItems, ...stageItems]);
      return { status: 'complete', stages: next };
    }
  }

  let moved = 0;
  for (const plan of plans) {
    let cursor: string | undefined;
    do {
      const page = await dealRepo.query({ index: 'GSI4', pk: `DEAL#STAGE#${pipelineId}#${plan.from}`, limit: DEALS_PER_BATCH, cursor });
      if (page.items.length === 0) break;
      const batchItems = page.items.flatMap((d) => buildMoveDealTx(d, plan.target, actorId, pipelineId).items);
      await transact(batchItems);
      moved += page.items.length;
      cursor = page.nextCursor;
    } while (cursor);
  }

  const remaining = (await Promise.all(plans.map((p) => countDealsInStage(pipelineId, p.from)))).reduce((a, b) => a + b, 0);
  if (remaining > 0) {

    return { status: 'pending', stages: current, pendingStageIds: plans.map((p) => p.from), movedCount: moved, remainingCount: remaining };
  }

  await transact(stageItems);
  return { status: 'complete', stages: next, movedCount: moved };
}
