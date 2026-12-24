import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, Audit } from './primitives';

export const WeeklyHours = z.record(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']), z.array(z.object({ start: z.string(), end: z.string() })));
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
export const CreateSchedulingLinkInput = SchedulingLink.omit({ id: true, ownerId: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true })
  .partial({ bufferMinutes: true, minNoticeHours: true, maxDaysAhead: true, isActive: true });
export type SchedulingLink = z.infer<typeof SchedulingLink>;
export type StoredSchedulingLink = SchedulingLink & DynamoPrimaryKey;
