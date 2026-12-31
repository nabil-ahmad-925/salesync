import { z } from 'zod';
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
// Rules for what a client sends. The stored record above stays lenient so older rows keep loading.
const UserName = z.string().trim().min(1).max(200);
const isHttpUrl = (s: string): boolean => { try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };
export const InviteUserInput = z.object({ email: z.string().email(), name: UserName, roleId: Id });
export const UpdateUserInput = z.object({
  name: UserName.optional(),
  isActive: z.boolean().optional(),
  timezone: z.string().max(64).nullable().optional(),
  avatarUrl: z.string().max(2000).refine(isHttpUrl, 'avatarUrl must be an http(s) URL').nullable().optional(),
});
/** What a person may change about themselves (PATCH /me). Email, role and status are their admin's to change. */
export const UpdateMeInput = z.object({ name: UserName.optional(), timezone: z.string().max(64).nullable().optional() });
export const SetUserRoleInput = z.object({ roleId: Id });
export type User = z.infer<typeof User>;
export type InviteUserInput = z.infer<typeof InviteUserInput>;
export type UpdateUserInput = z.infer<typeof UpdateUserInput>;
