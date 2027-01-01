import { z } from 'zod';
import { Id, IsoTimestamp, IsoDate, InputIsoDate, Audit } from './primitives';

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
  calendarSyncPending: z.boolean().default(false),
  calendarSyncError: z.string().nullable().default(null),
  calendarSyncAction: z.enum(['delete_old', 'create_new', 'repair_lookup', 'update_event']).nullable().default(null),
  pendingOldCalendarAccountId: Id.nullable().default(null),
  pendingOldExternalEventId: z.string().nullable().default(null),
  calendarEventRemoved: z.boolean().default(false),
  pendingLookupExternalEventId: z.string().nullable().default(null),
  // The time zone the calendar event was last sent in. Null on events sent before this was recorded.
  calendarTimezone: z.string().nullable().default(null),
}).merge(Audit);

const serverOwned = {
  id: true, done: true, doneAt: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, externalEventId: true,
  calendarSyncPending: true, calendarSyncError: true, calendarSyncAction: true, pendingOldCalendarAccountId: true, pendingOldExternalEventId: true,
  calendarEventRemoved: true, pendingLookupExternalEventId: true, calendarTimezone: true,
} as const;
// Stricter rules apply to what a client SENDS. The stored-record schema above stays lenient so old rows still read back.
const isHttpUrl = (s: string): boolean => { try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };
const inputRules = {
  dueDate: InputIsoDate,
  subject: z.string().trim().min(1).max(300),
  dueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'dueTime must be HH:MM from 00:00 to 23:59').nullable(),
  location: z.string().max(2000).nullable(),
  videoLink: z.string().max(2000).refine(isHttpUrl, 'videoLink must be an http(s) URL').nullable(),
  participantIds: z.array(Id).max(100),
  attendeeEmails: z.array(z.string().email()).max(100),
};
export const CreateActivityInput = Activity.omit(serverOwned).extend(inputRules).partial({
  dueTime: true, durationMinutes: true, priority: true, ownerId: true, dealId: true, leadId: true, contactId: true,
  organizationId: true, participantIds: true, attendeeEmails: true, location: true, videoLink: true, note: true,
  calendarAccountId: true,
});
export const UpdateActivityInput = CreateActivityInput.partial();
export type Activity = z.infer<typeof Activity>;
export type CreateActivityInput = z.infer<typeof CreateActivityInput>;
