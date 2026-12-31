'use client';
import { get } from './api/client';
import type { Me } from '@/components/AppShell';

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
  // lastLoginAt is still empty on the very first visit (the server fills it in on that same request).
  if (me.permissions.includes('users:manage') && !me.user.lastLoginAt) return '/settings/?tab=team';
  return '/deals/';
}

/** Whether a person may land on a page at all; anything else sends them home. */
export function allowedFor(path: string, isPlatformAdmin: boolean): boolean {
  return isPlatformAdmin ? isPlatformPath(path) : !under(path, '/companies');
}

/**
 * Right after signing in (or opening the site while signed in): the page they asked for if it suits them, otherwise their home.
 * If Salesync refuses the account (deactivated), any app page shows "Your account isn't active", so My account is used.
 */
export async function destinationAfterSignIn(requested: string | null): Promise<string> {
  try {
    const [me, access] = await Promise.all([get<Me>('/me'), get<{ isPlatformAdmin: boolean }>('/platform/access').catch(() => ({ isPlatformAdmin: false }))]);
    if (requested && allowedFor(requested, access.isPlatformAdmin)) return requested;
    return homeFor(me, access.isPlatformAdmin);
  } catch {
    return requested ?? '/account/';
  }
}
