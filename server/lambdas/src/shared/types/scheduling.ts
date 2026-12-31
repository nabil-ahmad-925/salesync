import { z } from 'zod';
import { Id, Audit } from './primitives';

const Weekday = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
// Partial: a day that is left out simply has no hours. (z.record with an enum key would require all seven days.)
export const WeeklyHours = z.partialRecord(Weekday, z.array(z.object({ start: z.string(), end: z.string() })));
export const SchedulingLink = z.object({
  id: Id,
  ownerId: Id,
  slug: z.string().regex(/^[a-z0-9-]{3,60}$/),
  title: z.string().min(1),
  durationOptions: z.array(z.number().int().positive()).min(1),
  weeklyHours: WeeklyHours,
  timezone: z.string(),
  bufferMinutes: z.number().int().nonnegative(),
  minNoticeHours: z.number().int().nonnegative(),
  maxDaysAhead: z.number().int().positive(),
  isActive: z.boolean(),
}).merge(Audit);
// Rules for what a client sends. The stored record above stays lenient so older rows keep loading.
export const isTimeZone = (tz: string): boolean => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM from 00:00 to 23:59');
const TimeWindow = z.object({ start: ClockTime, end: ClockTime }).refine((w) => w.start < w.end, 'start must be before end');
const inputRules = {
  title: z.string().trim().min(1).max(200),
  durationOptions: z.array(z.number().int().positive().max(1440)).min(1).max(10),
  weeklyHours: z.partialRecord(Weekday, z.array(TimeWindow).max(10)),
  timezone: z.string().max(64).refine(isTimeZone, 'Unknown time zone'),
  bufferMinutes: z.number().int().nonnegative().max(1440),
  minNoticeHours: z.number().int().nonnegative().max(1_000_000),
  maxDaysAhead: z.number().int().positive().max(3650),
};
export const CreateSchedulingLinkInput = SchedulingLink.omit({ id: true, ownerId: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true })
  .extend(inputRules)
  .partial({ bufferMinutes: true, minNoticeHours: true, maxDaysAhead: true, isActive: true });
export type SchedulingLink = z.infer<typeof SchedulingLink>;
