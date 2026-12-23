import { z } from 'zod';
import { Id, IsoTimestamp, IsoDate, Money, Audit, SourceOrigin } from './primitives';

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
  sequenceIds: z.array(Id),                                    
  bccToken: z.string(),            
}).merge(Audit);

const serverOwned = {
  id: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, nextActivityId: true,
  nextActivityAt: true, totalActivities: true, doneActivities: true, undoneActivities: true, lastActivityAt: true,
  isArchived: true, archivedAt: true, convertedDealId: true, convertedAt: true, bccToken: true, sequenceIds: true,
} as const;

export const CreateLeadInput = Lead.omit(serverOwned).partial({
  ownerId: true, labelIds: true, value: true, expectedCloseDate: true, contactId: true, organizationId: true,
  sourceOrigin: true, sourceChannelId: true, sourceChannelRef: true,
});
export const UpdateLeadInput = CreateLeadInput.partial();
export const ConvertLeadInput = z.object({ pipelineId: Id, stageId: Id });
export type Lead = z.infer<typeof Lead>;
export type CreateLeadInput = z.infer<typeof CreateLeadInput>;
export type UpdateLeadInput = z.infer<typeof UpdateLeadInput>;
