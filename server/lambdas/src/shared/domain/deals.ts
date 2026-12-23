import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { dealRepo, dealStatePk, orgRepo, pipelineRepo, contactRepo, stageSk, channelRepo } from '../db/repos';
import { relPuts, type Parent } from '../db/relations';
import { bump, eventItem, transact, type TxItem } from '../db/tx';
import { newId, nowIso, round2 } from '../db/util';
import { badRequest, notFound } from '../http/errors';
import { Pipeline, Stage } from '../types/pipeline';
import type { Deal, CreateDealInput } from '../types/deal';
import type { DealProduct } from '../types/product';
import type { Money } from '../types/primitives';

export interface PipelineWithStages extends Pipeline { stages: Stage[] }

export async function pipelineStages(pipelineId: string): Promise<Stage[]> {
  const res = await doc.send(new QueryCommand({
    TableName: tables.core, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :s)',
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
  Put: { TableName: tables.core, Item: { PK: `PIPELINE#${s.pipelineId}`, SK: stageSk(s), ...s, entityType: 'Stage', schemaVersion: 1 } },
});
export const stageDelete = (s: Stage): TxItem => ({ Delete: { TableName: tables.core, Key: { PK: `PIPELINE#${s.pipelineId}`, SK: stageSk(s) } } });

                                                                               
export function productsTotal(products: DealProduct[], fallbackCurrency = 'USD'): Money {
  const amount = products.reduce((sum, p) => sum + p.price.amount * p.quantity * (1 - p.discountPercent / 100) * (1 + p.taxPercent / 100), 0);
  return { amount: round2(amount), currency: products[0]?.price.currency ?? fallbackCurrency };
}

export async function countDealsInStage(pipelineId: string, stageId: string): Promise<number> {
  const res = await doc.send(new QueryCommand({
    TableName: tables.core, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p',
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
  const now = nowIso();
  const deal: Deal = {
    id: newId(), title: input.title, value: input.value ?? { amount: 0, currency: 'USD' }, pipelineId: input.pipelineId, stageId: input.stageId,
    stageChangedAt: now, status: 'open', wonAt: null, lostAt: null, lostReason: null, ownerId: input.ownerId ?? actorId,
    followerIds: input.followerIds ?? [], labelIds: input.labelIds ?? [], contactId: input.contactId ?? null,
    participantIds: (input.participantIds ?? []).filter((id) => id !== input.contactId), organizationId,
    expectedCloseDate: input.expectedCloseDate ?? null, probability: input.probability ?? null, originLeadId, sourceOrigin: input.sourceOrigin ?? 'manual',
    sourceChannelId: input.sourceChannelId ?? pipeline.defaultChannelId ?? null, sourceChannelRef: input.sourceChannelRef ?? null,
    products: [], sequenceIds: [], bccToken: newId().toLowerCase(), totalActivities: 0, doneActivities: 0, undoneActivities: 0,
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

                                                                                              
export async function moveDeal(deal: Deal, stageId: string, actorId: string, pipelineId = deal.pipelineId, expectedVersion?: number): Promise<Deal> {
  if (deal.status !== 'open') throw badRequest('Only open deals can be moved. Reopen the deal first');
  const stages = await pipelineStages(pipelineId);
  if (!stages.some((s) => s.id === stageId)) throw badRequest('stageId does not belong to that pipeline');
  const now = nowIso();
  const { item, next } = dealRepo.buildUpdate(deal, { stageId, pipelineId, stageChangedAt: now }, { expectedVersion });
  await transact([item, eventItem({
    entityType: 'deal', entityId: deal.id, actorId, type: 'stage_changed', channelId: deal.sourceChannelId, ownerId: deal.ownerId, pipelineId,
    changes: [{ field: 'stageId', from: deal.stageId, to: stageId }, ...(pipelineId !== deal.pipelineId ? [{ field: 'pipelineId', from: deal.pipelineId, to: pipelineId }] : [])],
  })]);
  return next;
}
