import { leadRepo, dealRepo, activityRepo } from '../db/repos';
import { listChildIds, relDelete } from '../db/relations';
import { diffChanges, eventItem, transact } from '../db/tx';
import { HttpError } from '../http/errors';
import { updateContact } from './contacts';

const ORG = (id: string) => ({ type: 'ORG' as const, id });

async function childIds(orgId: string, prefix: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await listChildIds(ORG(orgId), prefix, { limit: 100, cursor });
    ids.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return ids;
}

// Runs fn over ids a few at a time, so a big organization does not fire hundreds of writes at once.
async function inBatches(ids: string[], fn: (id: string) => Promise<void>): Promise<void> {
  for (let i = 0; i < ids.length; i += 10) await Promise.all(ids.slice(i, i + 10).map(fn));
}

async function detachLead(id: string, orgId: string, actorId: string): Promise<void> {
  const lead = await leadRepo.get(id);
  if (!lead || lead.organizationId !== orgId) return;
  const { item, next } = leadRepo.buildUpdate(lead, { organizationId: null });
  const changes = diffChanges(lead, next, ['organizationId']);
  await transact([item, relDelete(`LEAD#${id}`, ORG(orgId)), eventItem({ entityType: 'lead', entityId: id, actorId, type: 'updated', channelId: next.sourceChannelId, ownerId: next.ownerId, changes })]);
}

async function detachDeal(id: string, orgId: string, actorId: string): Promise<void> {
  const deal = await dealRepo.get(id);
  if (!deal || deal.organizationId !== orgId) return;
  const { item, next } = dealRepo.buildUpdate(deal, { organizationId: null });
  const changes = diffChanges(deal, next, ['organizationId']);
  await transact([item, relDelete(`DEAL#${id}`, ORG(orgId)), eventItem({ entityType: 'deal', entityId: id, actorId, type: 'updated', channelId: next.sourceChannelId, ownerId: next.ownerId, pipelineId: next.pipelineId, changes })]);
}

async function detachActivity(id: string, orgId: string, actorId: string): Promise<void> {
  const activity = await activityRepo.get(id);
  if (!activity || activity.organizationId !== orgId) return;
  const { item, next } = activityRepo.buildUpdate(activity, { organizationId: null });
  const changes = diffChanges(activity, next, ['organizationId']);
  await transact([item, relDelete(`ACT#${id}`, ORG(orgId)), eventItem({ entityType: 'activity', entityId: id, actorId, type: 'updated', ownerId: next.ownerId, changes })]);
}

const ignoreMissing = (e: unknown): void => { if (!(e instanceof HttpError && e.status === 404)) throw e; };

/**
 * Records keep an organizationId, so deleting an organization must first clear it from every contact, lead, deal
 * and activity that points at it. Otherwise they keep a reference to a record that no longer exists.
 * Safe to run again if it stops part-way: records that are already detached are skipped.
 */
export async function detachOrganizationReferences(orgId: string, actorId: string): Promise<void> {
  const [contactIds, leadIds, dealIds, activityIds] = await Promise.all([
    childIds(orgId, 'CONTACT#'), childIds(orgId, 'LEAD#'), childIds(orgId, 'DEAL#'), childIds(orgId, 'ACT#'),
  ]);
  await inBatches(contactIds, (id) => updateContact(id, { organizationId: null }, actorId).then(() => undefined).catch(ignoreMissing));
  await inBatches(leadIds, (id) => detachLead(id, orgId, actorId));
  await inBatches(dealIds, (id) => detachDeal(id, orgId, actorId));
  await inBatches(activityIds, (id) => detachActivity(id, orgId, actorId));
}
