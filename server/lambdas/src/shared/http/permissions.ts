import { doc, tables } from '../db/client';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { expandPermissions, isAdminOnly, type Permission } from '../types/permissions';
import { Role } from '../types/role';
import { HttpError, forbidden } from './errors';
import type { Req } from './router';
import { requireTenantId } from '../db/tenant-context';

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; perms: ReadonlySet<Permission> }>();

                                                                                 
export async function getRolePermissions(roleId: string): Promise<ReadonlySet<Permission>> {
  const key = `${requireTenantId()}#${roleId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.perms;
  const res = await doc.send(new GetCommand({ TableName: tables.settings, Key: { PK: 'CONFIG#ROLE', SK: roleId } }));
  if (!res.Item) throw new HttpError('forbidden', 'Your role no longer exists');
  const role = Role.parse(res.Item);
  // Checked here as well as when a role is saved, so a custom role stored before this rule gets no team or role access either.
  const perms: ReadonlySet<Permission> = expandPermissions(role.isSystem ? role.permissions : role.permissions.filter((p) => !isAdminOnly(p)));
  cache.set(key, { at: Date.now(), perms });
  return perms;
}
export const clearPermissionCache = () => cache.clear();

type CrmArea = 'contacts' | 'organizations' | 'leads' | 'deals' | 'activities' | 'notes' | 'files';
                                                                                                
export function assertCanDelete(req: Req, area: CrmArea, ownerId: string | undefined): void {
  if (req.can(`${area}:delete` as Permission)) return;
  if (ownerId === req.ctx.userId && req.can(`${area}:delete_own` as Permission)) return;
  throw forbidden();
}

/** Editing or completing a record: the owner may, and so may anyone allowed to delete any record in this area (admin, manager). */
export function assertCanModify(req: Req, area: CrmArea, ownerId: string | undefined): void {
  if (ownerId === req.ctx.userId || req.can(`${area}:delete` as Permission)) return;
  throw forbidden();
}
