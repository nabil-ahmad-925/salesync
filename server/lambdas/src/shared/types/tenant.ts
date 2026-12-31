import { z } from 'zod';
import { Id, IsoTimestamp } from './primitives';

// A customer company. Each one is a separate tenant: its records live under its own TENANT#<id> partition.
export const TenantStatus = z.enum(['provisioning', 'active']);
// Company ids made by the app are generated ids; the platform's own company keeps whatever id it was seeded with.
export const TenantId = z.string().min(1).max(64);
export const Tenant = z.object({
  id: TenantId,
  name: z.string().min(1).max(120),
  adminName: z.string().min(1).max(120),
  adminEmail: z.string().email(),
  adminUserId: Id.nullable(),
  status: TenantStatus,
  createdAt: IsoTimestamp,
  createdBy: z.string(),
});

export const CreateTenantInput = z.object({
  companyName: z.string().trim().min(1, 'Enter the company name').max(120),
  adminName: z.string().trim().min(1, "Enter the admin's name").max(120),
  adminEmail: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
});

/** Whether the company's first admin has set their own password yet, read from Cognito. */
export const AdminInviteStatus = z.enum(['invited', 'active', 'disabled', 'unknown']);

export type Tenant = z.infer<typeof Tenant>;
export type CreateTenantInput = z.infer<typeof CreateTenantInput>;
export type AdminInviteStatus = z.infer<typeof AdminInviteStatus>;
