import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp, Audit } from './primitives';

export const User = z.object({
  id: Id.or(z.string().min(1)),                           
  tenantId: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1),
  roleId: Id,
  isActive: z.boolean(),
  avatarUrl: z.string().nullable(),
  timezone: z.string().nullable(),
  lastLoginAt: IsoTimestamp.nullable(),
}).merge(Audit);
export const InviteUserInput = z.object({ email: z.string().email(), name: z.string().min(1), roleId: Id });
export const UpdateUserInput = z.object({
  name: z.string().min(1).optional(),
  isActive: z.boolean().optional(),
  timezone: z.string().nullable().optional(),
  avatarUrl: z.string().nullable().optional(),
});
export const SetUserRoleInput = z.object({ roleId: Id });
export type User = z.infer<typeof User>;
export type StoredUser = User & DynamoPrimaryKey;
export type InviteUserInput = z.infer<typeof InviteUserInput>;
export type UpdateUserInput = z.infer<typeof UpdateUserInput>;
