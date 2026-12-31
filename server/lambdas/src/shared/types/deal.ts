import { z } from 'zod';
import { Id, IsoTimestamp, IsoDate, Money, InputIsoDate, InputMoney, Audit, SourceOrigin, count } from './primitives';

// Deal values cannot be negative (a refund/discount is not a deal).
const DealValue = InputMoney.refine((m) => m.amount >= 0, 'Deal value cannot be negative');
export const DealStatus = z.enum(['open', 'won', 'lost']);

export const Deal = z.object({
  id: Id,
  title: z.string().min(1).max(200),
  value: Money,
  pipelineId: Id,
  stageId: Id,
  stageChangedAt: IsoTimestamp,
  status: DealStatus,
  wonAt: IsoTimestamp.nullable(),
  lostAt: IsoTimestamp.nullable(),
  lostReason: z.string().nullable(),
  ownerId: Id,
  followerIds: z.array(Id),
  labelIds: z.array(Id),
  contactId: Id.nullable(),
  participantIds: z.array(Id),
  organizationId: Id.nullable(),
  expectedCloseDate: IsoDate.nullable(),
                                                                                                                                          
  probability: z.number().min(0).max(100).nullable().default(null),
  originLeadId: Id.nullable(),
  sourceOrigin: SourceOrigin,
  sourceChannelId: Id.nullable(),
  sourceChannelRef: z.string().nullable(),
  totalActivities: count,
  doneActivities: count,
  undoneActivities: count,
  lastActivityAt: IsoTimestamp.nullable(),
  nextActivityAt: IsoTimestamp.nullable(),
  emailMessagesCount: count,
  version: z.number().int().nonnegative(),
}).merge(Audit);

const serverOwned = {
  id: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, stageChangedAt: true, status: true,
  wonAt: true, lostAt: true, lostReason: true, originLeadId: true,
  totalActivities: true, doneActivities: true, undoneActivities: true, lastActivityAt: true, nextActivityAt: true,
  emailMessagesCount: true, version: true,
} as const;

// Stricter than the stored record above, so older rows keep loading.
const inputRules = { title: z.string().trim().min(1).max(200), value: DealValue, expectedCloseDate: InputIsoDate.nullable() };
export const CreateDealInput = Deal.omit(serverOwned).extend(inputRules).partial({
  value: true, ownerId: true, followerIds: true, labelIds: true, contactId: true, participantIds: true,
  organizationId: true, expectedCloseDate: true, probability: true, sourceOrigin: true, sourceChannelId: true, sourceChannelRef: true,
});
                                                   
// `probability` is redeclared without its default, so an edit that omits it leaves the stored value alone.
export const UpdateDealInput = CreateDealInput.omit({ pipelineId: true, stageId: true }).partial()
  .extend({ probability: z.number().min(0).max(100).nullable().optional(), version: z.number().int().optional() });
export const MoveDealInput = z.object({ stageId: Id, pipelineId: Id.optional(), version: z.number().int().optional() });
export const LostDealInput = z.object({ reason: z.string().max(500).optional(), version: z.number().int().optional() });
export const StatusInput = z.object({ version: z.number().int().optional() });
export type Deal = z.infer<typeof Deal>;
export type CreateDealInput = z.infer<typeof CreateDealInput>;
export type UpdateDealInput = z.infer<typeof UpdateDealInput>;
