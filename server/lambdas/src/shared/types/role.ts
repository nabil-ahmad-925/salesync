import { z } from 'zod';
import { Id, Audit } from './primitives';
import { Permission } from './permissions';

export const Role = z.object({
  id: Id,
  name: z.string().min(1).max(60),
  permissions: z.array(Permission),
  isSystem: z.boolean(),
  description: z.string().max(200).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
}).merge(Audit);
export const CreateRoleInput = z.object({ name: z.string().trim().min(1).max(60), permissions: z.array(Permission), description: z.string().trim().max(200).optional(), color: Role.shape.color });
export const UpdateRoleInput = CreateRoleInput.partial();
export type Role = z.infer<typeof Role>;
export type CreateRoleInput = z.infer<typeof CreateRoleInput>;
export type UpdateRoleInput = z.infer<typeof UpdateRoleInput>;
