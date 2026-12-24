import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, Audit } from './primitives';
import { Permission } from './permissions';

export const Role = z.object({
  id: Id,
  name: z.string().min(1).max(60),
  permissions: z.array(Permission),
  isSystem: z.boolean(),
}).merge(Audit);
export const CreateRoleInput = z.object({ name: Role.shape.name, permissions: z.array(Permission) });
export const UpdateRoleInput = CreateRoleInput.partial();
export type Role = z.infer<typeof Role>;
export type StoredRole = Role & DynamoPrimaryKey;
export type CreateRoleInput = z.infer<typeof CreateRoleInput>;
export type UpdateRoleInput = z.infer<typeof UpdateRoleInput>;
