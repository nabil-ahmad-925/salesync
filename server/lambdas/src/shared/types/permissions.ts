import { z } from 'zod';

export const PERMISSIONS = [
  'contacts:read', 'contacts:write', 'contacts:delete', 'contacts:delete_own',
  'organizations:read', 'organizations:write', 'organizations:delete', 'organizations:delete_own',
  'leads:read', 'leads:write', 'leads:delete', 'leads:delete_own',
  'deals:read', 'deals:write', 'deals:delete', 'deals:delete_own',
  'activities:read', 'activities:write', 'activities:delete', 'activities:delete_own',
  'notes:read', 'notes:write', 'notes:delete', 'notes:delete_own',
  'files:read', 'files:write', 'files:delete', 'files:delete_own',
  'pipelines:read', 'pipelines:manage',
  'settings:read', 'settings:manage',
  'insights:read', 'insights:manage',
  'projects:read', 'projects:write', 'projects:delete', 'projects:credentials',
  'canvas:read', 'canvas:write', 'canvas:delete',
  'calendar:own', 'inbox:own',
  'users:manage', 'roles:manage',
  // `write` and `manage` are the broad forms held by the built-in roles. Custom roles pick each operation by itself.
  'contacts:create', 'contacts:update', 'organizations:create', 'organizations:update', 'leads:create', 'leads:update',
  'deals:create', 'deals:update', 'activities:create', 'activities:update', 'notes:create', 'notes:update', 'files:create', 'files:update',
  'projects:create', 'projects:update', 'canvas:create', 'canvas:update',
  'pipelines:create', 'pipelines:update', 'pipelines:delete', 'settings:create', 'settings:update', 'settings:delete',
  'users:read', 'users:create', 'users:update', 'roles:read', 'roles:create', 'roles:update', 'roles:delete',
] as const;
export const Permission = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof Permission>;

const crm = ['contacts', 'organizations', 'leads', 'deals', 'activities', 'notes', 'files'] as const;
const kinds = (suffixes: string[]) => crm.flatMap((e) => suffixes.map((s) => `${e}:${s}` as Permission));
const readAll = kinds(['read']);
const manage: Permission[] = [
  ...kinds(['read', 'write', 'delete']),
  'pipelines:read', 'pipelines:manage', 'settings:read', 'settings:manage', 'insights:read', 'insights:manage',
  'projects:read', 'projects:write', 'projects:delete', 'projects:credentials',
  'canvas:read', 'canvas:write', 'canvas:delete', 'calendar:own', 'inbox:own',
];

                                                                 
export const SYSTEM_ROLES: Record<'admin' | 'manager' | 'rep' | 'viewer', Permission[]> = {
  admin: [...manage, 'users:manage', 'roles:manage'],
  manager: manage,
  rep: [
    ...kinds(['read', 'write', 'delete_own']),
    'pipelines:read', 'settings:read', 'insights:read', 'projects:read', 'canvas:read', 'calendar:own', 'inbox:own',
  ],
  viewer: [...readAll, 'pipelines:read', 'settings:read', 'insights:read', 'projects:read', 'canvas:read'],
};

/** Managing the team and its roles belongs to the built-in admin role alone: a custom role can never hold these. */
export const isAdminOnly = (p: Permission): boolean => p.startsWith('users:') || p.startsWith('roles:');

/** Everything a stored list of permissions allows: `write` covers create and update, `manage` covers every operation, `delete` covers own records. */
export function expandPermissions(stored: readonly Permission[]): Set<Permission> {
  const out = new Set<Permission>(stored);
  const known = new Set<string>(PERMISSIONS);
  const add = (p: string) => { if (known.has(p)) out.add(p as Permission); };
  for (const p of stored) {
    const [area, op] = p.split(':');
    if (op === 'write') { add(`${area}:create`); add(`${area}:update`); }
    if (op === 'manage') for (const o of ['read', 'create', 'update', 'delete']) add(`${area}:${o}`);
    if (op === 'delete' || op === 'manage') add(`${area}:delete_own`);
  }
  return out;
}
