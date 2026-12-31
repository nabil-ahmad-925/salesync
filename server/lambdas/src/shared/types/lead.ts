import { z } from 'zod';
import { Id, IsoTimestamp, IsoDate, Money, InputIsoDate, InputMoney, Audit, SourceOrigin } from './primitives';

// Lead values cannot be negative (same rule as deals).
export const LeadValue = InputMoney.refine((m) => m.amount >= 0, 'Lead value cannot be negative');

export const Lead = z.object({
  id: Id,
  title: z.string().min(1).max(200),
  ownerId: Id,
  labelIds: z.array(Id),
  value: Money.nullable(),
  expectedCloseDate: IsoDate.nullable(),
  contactId: Id.nullable(),
  organizationId: Id.nullable(),
  sourceOrigin: SourceOrigin,
  sourceChannelId: Id.nullable(),
  sourceChannelRef: z.string().nullable(),
  nextActivityId: Id.nullable(),
  nextActivityAt: IsoTimestamp.nullable(),
  totalActivities: z.number().int().nonnegative(),
  doneActivities: z.number().int().nonnegative(),
  undoneActivities: z.number().int().nonnegative(),
  lastActivityAt: IsoTimestamp.nullable(),
  isArchived: z.boolean(),
  archivedAt: IsoTimestamp.nullable(),
  convertedDealId: Id.nullable(),
  convertedAt: IsoTimestamp.nullable(),
}).merge(Audit);

const serverOwned = {
  id: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, nextActivityId: true,
  nextActivityAt: true, totalActivities: true, doneActivities: true, undoneActivities: true, lastActivityAt: true,
  isArchived: true, archivedAt: true, convertedDealId: true, convertedAt: true,
} as const;

// Stricter than the stored record above, so older rows keep loading.
const inputRules = {
  title: z.string().trim().min(1).max(200),
  value: LeadValue.nullable(),
  expectedCloseDate: InputIsoDate.nullable(),
  sourceChannelRef: z.string().max(500).nullable(),
};
export const CreateLeadInput = Lead.omit(serverOwned).extend(inputRules).partial({
  ownerId: true, labelIds: true, value: true, expectedCloseDate: true, contactId: true, organizationId: true,
  sourceOrigin: true, sourceChannelId: true, sourceChannelRef: true,
});
export const UpdateLeadInput = CreateLeadInput.partial();
export const ConvertLeadInput = z.object({ pipelineId: Id, stageId: Id });
export type Lead = z.infer<typeof Lead>;
export type CreateLeadInput = z.infer<typeof CreateLeadInput>;
export type UpdateLeadInput = z.infer<typeof UpdateLeadInput>;
