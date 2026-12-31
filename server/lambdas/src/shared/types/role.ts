import { z } from 'zod';
import { Id, Audit } from './primitives';
import { Permission } from './permissions';

export const Role = z.object({
  id: Id,
  name: z.string().min(1).max(60),
  permissions: z.array(Permission),
  isSystem: z.boolean(),
}).merge(Audit);
export const CreateRoleInput = z.object({ name: z.string().trim().min(1).max(60), permissions: z.array(Permission) });
export const UpdateRoleInput = CreateRoleInput.partial();
export type Role = z.infer<typeof Role>;
export type CreateRoleInput = z.infer<typeof CreateRoleInput>;
export type UpdateRoleInput = z.infer<typeof UpdateRoleInput>;
