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
