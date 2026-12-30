import { z } from 'zod';
import { Id, IsoTimestamp, ContactPoint, Audit, count } from './primitives';

export const Contact = z.object({
  id: Id,
  firstName: z.string().min(1).max(100),
  lastName: z.string().max(100),
  name: z.string(),
  role: z.string().max(100).default(''),
  ownerId: Id,
  followerIds: z.array(Id),
  labelIds: z.array(Id),
  emails: z.array(ContactPoint).max(10),
  phones: z.array(ContactPoint).max(10),
  organizationId: Id.nullable(),
  statusId: Id.nullable(),
  sourceChannelId: Id.nullable(),
  linkedinUrl: z.string().url().nullable(),
  firstReachedAt: IsoTimestamp.nullable(),
  repliedAt: IsoTimestamp.nullable(),
  openDealsCount: count,
  closedDealsCount: count,
  totalActivities: count,
  doneActivities: count,
  undoneActivities: count,
  lastActivityAt: IsoTimestamp.nullable(),
  nextActivityAt: IsoTimestamp.nullable(),
}).merge(Audit);

export const contactServerOwned = {
  id: true, name: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true,
  firstReachedAt: true, repliedAt: true, openDealsCount: true, closedDealsCount: true,
  totalActivities: true, doneActivities: true, undoneActivities: true, lastActivityAt: true, nextActivityAt: true,
} as const;

// Names a client sends cannot be blank. The stored record stays lenient so older rows keep loading.
export const CreateContactInput = Contact.omit(contactServerOwned).extend({ firstName: z.string().trim().min(1).max(100) }).partial({
  lastName: true, role: true, ownerId: true, followerIds: true, labelIds: true, emails: true, phones: true,
  organizationId: true, statusId: true, sourceChannelId: true, linkedinUrl: true,
});

// `role` is redeclared without its default: a default survives partial() and would wipe the role on every edit that omits it.
export const UpdateContactInput = CreateContactInput.partial().extend({ role: z.string().max(100).optional() });

export type Contact = z.infer<typeof Contact>;
export type CreateContactInput = z.infer<typeof CreateContactInput>;
export type UpdateContactInput = z.infer<typeof UpdateContactInput>;

