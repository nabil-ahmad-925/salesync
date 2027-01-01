import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { roleRepo, userRepo } from '../db/repos';
import { doc, tables } from '../db/client';
import { newId, nowIso } from '../db/util';
import { badRequest, conflict, duplicate, forbidden } from '../http/errors';
import { clearPermissionCache } from '../http/permissions';
import type { Req } from '../http/router';
import { expandPermissions, isAdminOnly, type Permission } from '../types/permissions';
import { Role, type CreateRoleInput, type UpdateRoleInput } from '../types/role';

/*
 * A company's roles. Its own admins manage them in Settings (handlers/users); the Salesync platform admin can do the same for any
 * company (handlers/tenants). Both follow these rules. They work on the current tenant.
 */

/** Nobody can hand out, change or take away more than they have themselves. */
export function assertWithinOwn(req: Req, permissions: readonly Permission[]): void {
  if ([...expandPermissions(permissions)].some((p) => !req.can(p))) throw forbidden('That role has permissions yours does not');
}
function assertNoAdminOnly(permissions: readonly Permission[]): void {
  if (permissions.some(isAdminOnly)) throw badRequest('Only the built-in Admin role can manage the team and roles');
}
async function assertRoleNameFree(name: string, exceptId?: string): Promise<void> {
  const wanted = name.trim().toLowerCase();
  const taken = (await roleRepo.all('CONFIG#ROLE')).some((r) => r.id !== exceptId && r.name.trim().toLowerCase() === wanted);
  if (taken) throw duplicate('A role with that name already exists');
}

export const listRoles = async () => ({ items: await roleRepo.all('CONFIG#ROLE') });

export async function createRole(req: Req, body: CreateRoleInput): Promise<Role> {
  assertNoAdminOnly(body.permissions);
  assertWithinOwn(req, body.permissions);
  await assertRoleNameFree(body.name);
  const now = nowIso();
  return roleRepo.create(Role.parse({ id: newId(), name: body.name, permissions: [...new Set(body.permissions)], isSystem: false, description: body.description, color: body.color, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}

export async function updateRole(req: Req, id: string, body: UpdateRoleInput): Promise<Role> {
  const role = await roleRepo.require(id, 'role');
  if (role.isSystem) throw forbidden('Built-in roles cannot be changed');
  assertNoAdminOnly(body.permissions ?? []);
  assertWithinOwn(req, [...role.permissions, ...(body.permissions ?? [])]);
  if (body.name && body.name.toLowerCase() !== role.name.trim().toLowerCase()) await assertRoleNameFree(body.name, role.id);
  const updated = await roleRepo.update(role.id, { ...body, ...(body.permissions ? { permissions: [...new Set(body.permissions)] } : {}) });
  clearPermissionCache();
  return updated;
}

export async function deleteRole(req: Req, id: string): Promise<{ ok: true }> {
  const role = await roleRepo.require(id, 'role');
  if (role.isSystem) throw forbidden('System roles cannot be deleted');
  assertWithinOwn(req, role.permissions);
  const users = await userRepo.all('TYPE#USER', { index: 'GSI2' });
  if (users.some((u) => u.roleId === role.id)) throw conflict('A role cannot be deleted while a user holds it');
  await doc.send(new TransactWriteCommand({ TransactItems: [{ Delete: { TableName: tables.settings, Key: roleRepo.metaKey(role.id) } }] }));
  clearPermissionCache();
  return { ok: true };
}
