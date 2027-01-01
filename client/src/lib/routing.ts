'use client';
import { DEV_BYPASS } from './auth';
import { get } from './api/client';
import type { Me } from '@/components/AppShell';
import type { Permission } from '@shared/types/permissions';

export const PLATFORM_PATHS = ['/companies', '/account'];
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`);
export const isPlatformPath = (path: string) => PLATFORM_PATHS.some((b) => under(path, b));

export function homeFor(me: Me, isPlatformAdmin: boolean): string {
  if (isPlatformAdmin) return '/companies/';
  if (DEV_BYPASS) return '/contacts/';
  const first = NEEDS.find(([base, needed]) => base !== '/integrations' && needed.some((p) => me.permissions.includes(p)));
  return first ? `${first[0]}/` : '/account/';
}

const NEEDS: [string, Permission[]][] = [
  ['/contacts', ['contacts:read', 'organizations:read']], ['/organizations', ['organizations:read']], ['/calendar', ['activities:read']], ['/deals', ['deals:read']], ['/leads', ['leads:read']],
  ['/insights', ['insights:read']], ['/inbox', ['inbox:own']], ['/projects', ['projects:read']], ['/canvas', ['canvas:read']],
  ['/integrations', ['calendar:own', 'inbox:own']],
];

export function allowedFor(path: string, isPlatformAdmin: boolean, permissions: readonly Permission[]): boolean {
  if (isPlatformAdmin) return isPlatformPath(path);
  if (under(path, '/companies')) return false;
  const rule = NEEDS.find(([base]) => under(path, base));
  return !rule || rule[1].some((p) => permissions.includes(p));
}

/** A link to one record, such as /deals/123/, still opens that record. A module's own page does not: everyone starts from home. */
const oneRecord = (path: string | null) => (path && /^\/[^/?#]+\/[^/?#]+/.test(path) ? path : null);

export async function destinationAfterSignIn(next: string | null): Promise<string> {
  const requested = oneRecord(next);
  try {
    const [me, access] = await Promise.all([get<Me>('/me'), get<{ isPlatformAdmin: boolean }>('/platform/access').catch(() => ({ isPlatformAdmin: false }))]);
    if (requested && allowedFor(requested, access.isPlatformAdmin, me.permissions)) return requested;
    return homeFor(me, access.isPlatformAdmin);
  } catch {
    return requested ?? '/contacts/';
  }
}
