'use client';
import { DEV_BYPASS } from './auth';
import { get } from './api/client';
import type { Me } from '@/components/AppShell';
import type { Permission } from '@shared/types/permissions';

/*
 * Where each person belongs, decided in one place so every entry point (sign-in, the bare site address, a typed URL)
 * sends them straight to the right screen instead of passing through another page first.
 *
 *   Platform admin                          → Companies (their app is only Companies and My account)
 *   Company admin, first sign-in            → Settings → Team (their first job: invite their people)
 *   Everyone else (and admins after that)   → Deals, the CRM's main board
 */
export const PLATFORM_PATHS = ['/companies', '/account'];
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`);
export const isPlatformPath = (path: string) => PLATFORM_PATHS.some((b) => under(path, b));

export function homeFor(me: Me, isPlatformAdmin: boolean): string {
  if (isPlatformAdmin) return '/companies/';
  if (DEV_BYPASS) return '/deals/'; // the preview's made-up person has no permissions listed
  // lastLoginAt is still empty on the very first visit (the server fills it in on that same request).
  if (me.permissions.includes('users:create') && !me.user.lastLoginAt) return '/settings/?tab=team';
  const first = NEEDS.find(([base, needed]) => base !== '/integrations' && needed.some((p) => me.permissions.includes(p)));
  return first ? `${first[0]}/` : '/account/';
}

// What a role needs (any one of these) to open each part of the app. My account and Settings are open to everyone.
const NEEDS: [string, Permission[]][] = [
  ['/deals', ['deals:read']], ['/leads', ['leads:read']], ['/contacts', ['contacts:read', 'organizations:read']], ['/organizations', ['organizations:read']],
  ['/calendar', ['activities:read']], ['/projects', ['projects:read']], ['/inbox', ['inbox:own']], ['/insights', ['insights:read']], ['/canvas', ['canvas:read']],
  ['/integrations', ['calendar:own', 'inbox:own']],
];

/** Whether a person may land on a page at all; anything else sends them home. */
export function allowedFor(path: string, isPlatformAdmin: boolean, permissions: readonly Permission[]): boolean {
  if (isPlatformAdmin) return isPlatformPath(path);
  if (under(path, '/companies')) return false;
  const rule = NEEDS.find(([base]) => under(path, base));
  return !rule || rule[1].some((p) => permissions.includes(p));
}

/**
 * Right after signing in (or opening the site while signed in): the page they asked for if it suits them, otherwise their home.
 * If Salesync refuses the account (deactivated), any app page shows "Your account isn't active", so My account is used.
 */
export async function destinationAfterSignIn(requested: string | null): Promise<string> {
  try {
    const [me, access] = await Promise.all([get<Me>('/me'), get<{ isPlatformAdmin: boolean }>('/platform/access').catch(() => ({ isPlatformAdmin: false }))]);
    if (requested && allowedFor(requested, access.isPlatformAdmin, me.permissions)) return requested;
    return homeFor(me, access.isPlatformAdmin);
  } catch {
    return requested ?? '/account/';
  }
}
