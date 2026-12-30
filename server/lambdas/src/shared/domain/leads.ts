import { leadRepo, contactRepo, orgRepo, channelRepo, userRepo, labelRepo } from '../db/repos';
import { relPuts, type Parent } from '../db/relations';
import { eventItem, transact, type TxItem } from '../db/tx';
import { newId, nowIso } from '../db/util';
import { badRequest, notFound } from '../http/errors';
import type { CreateLeadInput, Lead } from '../types/lead';

/** Rejects an owner that is not an active user of this tenant and labels that do not exist. Called by the lead HTTP handlers only. */
export async function assertActiveOwner(ownerId: string | null | undefined, tenantId: string): Promise<void> {
  if (!ownerId) return;
  const owner = await userRepo.get(ownerId);
  if (!owner || owner.tenantId !== tenantId || !owner.isActive) throw badRequest('Unknown or inactive ownerId');
}

export async function assertValidOwnerAndLabels(input: { ownerId?: string | null; labelIds?: string[] }, tenantId: string): Promise<void> {
  await assertActiveOwner(input.ownerId, tenantId);
  const labelIds = [...new Set(input.labelIds ?? [])];
  if (labelIds.length) {
    const found = await Promise.all(labelIds.map((id) => labelRepo.get(id)));
    if (found.some((l) => !l)) throw badRequest('Unknown labelId');
  }
}

export async function createLead(input: CreateLeadInput, actorId: string, defaults: Partial<Lead> = {}): Promise<Lead> {
  const now = nowIso();
  if (input.contactId && !(await contactRepo.get(input.contactId))) throw notFound('contact');
  if (input.organizationId && !(await orgRepo.get(input.organizationId))) throw notFound('organization');
  if (input.sourceChannelId && !(await channelRepo.get(input.sourceChannelId))) throw badRequest('Unknown sourceChannelId');
  const lead: Lead = {
    id: newId(), title: input.title, ownerId: input.ownerId ?? actorId, labelIds: input.labelIds ?? [], value: input.value ?? null,
    expectedCloseDate: input.expectedCloseDate ?? null, contactId: input.contactId ?? null, organizationId: input.organizationId ?? null,
    sourceOrigin: input.sourceOrigin ?? 'manual', sourceChannelId: input.sourceChannelId ?? null, sourceChannelRef: input.sourceChannelRef ?? null,
    nextActivityId: null, nextActivityAt: null, totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null,
    isArchived: false, archivedAt: null, convertedDealId: null, convertedAt: null,
    createdAt: now, updatedAt: now, createdBy: actorId, deletedAt: null, ...defaults,
  };
  const parents: Parent[] = [
    ...(lead.contactId ? [{ type: 'CONTACT' as const, id: lead.contactId }] : []),
    ...(lead.organizationId ? [{ type: 'ORG' as const, id: lead.organizationId }] : []),
  ];
  const items: TxItem[] = [
    leadRepo.buildPut(lead), ...relPuts(`LEAD#${lead.id}`, parents),
    eventItem({ entityType: 'lead', entityId: lead.id, actorId, type: 'lead_created', channelId: lead.sourceChannelId, ownerId: lead.ownerId, meta: { title: lead.title } }),
  ];
  await transact(items);
  return lead;
}
