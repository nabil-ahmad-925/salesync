import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp } from './primitives';

export const EVENT_TYPES = [
  'created', 'updated', 'deleted', 'stage_changed', 'status_changed', 'outreach_sent', 'reply_received',
  'lead_created', 'lead_converted', 'deal_created', 'meeting_booked', 'deal_won', 'deal_lost', 'note_added',
  'activity_done', 'email_sent', 'email_received', 'credential_revealed',
] as const;
export const CrmEvent = z.object({
  id: Id,
  entityType: z.string(),
  entityId: z.string(),
  actorId: z.string(),
  at: IsoTimestamp,
  type: z.enum(EVENT_TYPES),
  channelId: Id.nullable(),
  ownerId: Id.nullable(),
  pipelineId: Id.nullable(),
  changes: z.array(z.object({ field: z.string(), from: z.unknown(), to: z.unknown() })),
  meta: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});
export type CrmEvent = z.infer<typeof CrmEvent>;
export type StoredCrmEvent = CrmEvent & DynamoPrimaryKey;
