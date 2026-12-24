import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp, Audit, Address, Money, count } from './primitives';

export const Organization = z.object({
  id: Id,
  name: z.string().min(1).max(200),
  ownerId: Id,
  followerIds: z.array(Id),
  labelIds: z.array(Id),
  address: Address.nullable(),
  website: z.string().nullable(),
  linkedinUrl: z.string().url().nullable(),
  industryId: Id.nullable(),
  annualRevenue: Money.nullable(),
  numberOfEmployees: z.number().int().nonnegative().nullable(),
  contactsCount: count,
  openDealsCount: count,
  closedDealsCount: count,
  totalActivities: count,
  doneActivities: count,
  undoneActivities: count,
  lastActivityAt: IsoTimestamp.nullable(),
  nextActivityAt: IsoTimestamp.nullable(),
}).merge(Audit);

export const orgServerOwned = {
  id: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, contactsCount: true,
  openDealsCount: true, closedDealsCount: true, totalActivities: true, doneActivities: true,
  undoneActivities: true, lastActivityAt: true, nextActivityAt: true,
} as const;

export const CreateOrganizationInput = Organization.omit(orgServerOwned).partial({
  ownerId: true, followerIds: true, labelIds: true, address: true, website: true, linkedinUrl: true,
  industryId: true, annualRevenue: true, numberOfEmployees: true,
});
export const UpdateOrganizationInput = CreateOrganizationInput.partial();
export type Organization = z.infer<typeof Organization>;
export type StoredOrganization = Organization & DynamoPrimaryKey;
export type CreateOrganizationInput = z.infer<typeof CreateOrganizationInput>;
export type UpdateOrganizationInput = z.infer<typeof UpdateOrganizationInput>;
