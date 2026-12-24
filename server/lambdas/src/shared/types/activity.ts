import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp, IsoDate, Audit } from './primitives';

export const ActivityType = z.enum(['call', 'meeting', 'task', 'deadline', 'email', 'lunch']);

export const Activity = z.object({
  id: Id,
  type: ActivityType,
  subject: z.string().min(1).max(300),
  done: z.boolean(),
  doneAt: IsoTimestamp.nullable(),
  dueDate: IsoDate,
  dueTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
  durationMinutes: z.number().int().positive().nullable(),
  priority: z.enum(['low', 'medium', 'high']).nullable(),
  ownerId: Id,
  dealId: Id.nullable(),
  leadId: Id.nullable(),
  contactId: Id.nullable(),
  organizationId: Id.nullable(),
  participantIds: z.array(Id),
  attendeeEmails: z.array(z.string().email()),
  location: z.string().nullable(),
  videoLink: z.string().nullable(),
  note: z.string().max(10_000).nullable(),
  calendarAccountId: Id.nullable(),
  externalEventId: z.string().nullable(),
}).merge(Audit);

const serverOwned = { id: true, done: true, doneAt: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, externalEventId: true } as const;
export const CreateActivityInput = Activity.omit(serverOwned).partial({
  dueTime: true, durationMinutes: true, priority: true, ownerId: true, dealId: true, leadId: true, contactId: true,
  organizationId: true, participantIds: true, attendeeEmails: true, location: true, videoLink: true, note: true,
  calendarAccountId: true,
});
export const UpdateActivityInput = CreateActivityInput.partial();
export type Activity = z.infer<typeof Activity>;
export type StoredActivity = Activity & DynamoPrimaryKey;
export type CreateActivityInput = z.infer<typeof CreateActivityInput>;
