import { doc, tables } from '../db/client';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { Permission } from '../types/permissions';
import { Role } from '../types/role';
import { HttpError, forbidden } from './errors';
import type { Req } from './router';

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; perms: ReadonlySet<Permission> }>();

                                                                                 
export async function getRolePermissions(roleId: string): Promise<ReadonlySet<Permission>> {
  const hit = cache.get(roleId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.perms;
  const res = await doc.send(new GetCommand({ TableName: tables.core, Key: { PK: 'CONFIG#ROLE', SK: roleId } }));
  if (!res.Item) throw new HttpError('forbidden', 'Your role no longer exists');
  const perms: ReadonlySet<Permission> = new Set(Role.parse(res.Item).permissions);
  cache.set(roleId, { at: Date.now(), perms });
  return perms;
}
export const clearPermissionCache = () => cache.clear();

type CrmArea = 'contacts' | 'organizations' | 'leads' | 'deals' | 'activities' | 'notes' | 'files';
                                                                                                
export function assertCanDelete(req: Req, area: CrmArea, ownerId: string | undefined): void {
  if (req.can(`${area}:delete` as Permission)) return;
  if (ownerId === req.ctx.userId && req.can(`${area}:delete_own` as Permission)) return;
  throw forbidden();
}
