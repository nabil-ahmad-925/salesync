'use client';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signOut, updatePassword } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { defaultStorage, sessionStorage as tabStorage } from 'aws-amplify/utils';

let configured = false;

// Sign-in happens on our own screens (/login, /forgot-password) through Cognito's SRP flow,
// so Amplify needs only the user pool and app client: no hosted-UI domain or OAuth redirects.
export function configureAuth(): void {
  if (configured || typeof window === 'undefined') return;
  Amplify.configure({
    Auth: {
      Cognito: {
        userPoolId: process.env.NEXT_PUBLIC_USER_POOL_ID ?? '',
        userPoolClientId: process.env.NEXT_PUBLIC_USER_POOL_CLIENT_ID ?? '',
        loginWith: { email: true },
      },
    },
  });
  applyTokenStore(getRemember());
  configured = true;
}

// "Remember me": tokens go to localStorage (kept across browser restarts) or to sessionStorage (gone when the browser closes).
// The choice is remembered so every later page load reads tokens from the same place.
const REMEMBER_KEY = 'salesync.rememberMe';
const applyTokenStore = (remember: boolean) => cognitoUserPoolsTokenProvider.setKeyValueStorage(remember ? defaultStorage : tabStorage);
export const getRemember = (): boolean => typeof window === 'undefined' || window.localStorage.getItem(REMEMBER_KEY) !== '0';
/** Call right before signIn so the new tokens are stored where the person chose. */
export function setRemember(remember: boolean): void {
  configureAuth();
  window.localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0');
  applyTokenStore(remember);
}

export const DEV_BYPASS = process.env.NEXT_PUBLIC_DEV_BYPASS_AUTH === '1';

export async function getAccessToken(): Promise<string | null> {
  if (DEV_BYPASS) return 'dev-bypass';
  configureAuth();
  try {
    const session = await fetchAuthSession();
    return session.tokens?.accessToken?.toString() ?? null;
  } catch { return null; }
}

/**
 * Only same-site paths are accepted as a post-login destination, so ?next= cannot send users elsewhere.
 * Null means "no particular page": the person goes to their own home (lib/routing.ts).
 */
export function safeNext(raw: string | null | undefined): string | null {
  return raw && raw.startsWith('/') && raw !== '/' && !raw.startsWith('//') && !raw.startsWith('/\\') && !raw.startsWith('/login') ? raw : null;
}

/** Sends the browser to the sign-in screen, remembering where to come back to. */
export function login(): void {
  if (typeof window === 'undefined' || window.location.pathname.startsWith('/login')) return;
  const here = window.location.pathname + window.location.search;
  window.location.replace(`/login/?next=${encodeURIComponent(here)}`);
}

export async function logout(): Promise<void> {
  configureAuth();
  try { await signOut(); } finally { window.location.replace('/login/'); }
}

/** Signs this person out on every browser and phone, for a lost laptop or a shared computer. Other devices lose access within the hour. */
export async function logoutEverywhere(): Promise<void> {
  configureAuth();
  try { await signOut({ global: true }); } finally { window.location.replace('/login/'); }
}

/** Change password while signed in. Cognito checks the current one. */
export async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  if (DEV_BYPASS) return;
  configureAuth();
  await updatePassword({ oldPassword, newPassword });
}

/** Turns Cognito/Amplify error names into messages a person can act on. */
export function authErrorMessage(e: unknown): string {
  const err = e as { name?: string; message?: string };
  switch (err?.name) {
    case 'NotAuthorizedException':
      if (/disabled/i.test(err.message ?? '')) return 'This account has been disabled. Ask your admin to re-enable it.';
      if (/attempts exceeded/i.test(err.message ?? '')) return 'Too many failed attempts. Wait a few minutes and try again.';
      if (/session is expired/i.test(err.message ?? '')) return 'This sign-in took too long. Start again.';
      if (/temporary password has expired/i.test(err.message ?? '')) return 'Your temporary password has expired. Ask your admin to send a new invite.';
      return 'Incorrect email or password.';
    case 'UserNotFoundException': return 'Incorrect email or password.';
    case 'PasswordResetRequiredException': return 'You need to reset your password before signing in.';
    case 'InvalidPasswordException': return err.message?.replace(/^Password does not conform to policy: /, '') ?? 'That password does not meet the rules.';
    case 'CodeMismatchException': return 'That code is not correct. Check it and try again.';
    case 'ExpiredCodeException': return 'That code has expired. Request a new one.';
    case 'LimitExceededException':
    case 'TooManyRequestsException':
    case 'TooManyFailedAttemptsException': return 'Too many attempts. Wait a few minutes and try again.';
    case 'EnableSoftwareTokenMFAException': return 'That code is not correct. Check the time on your phone and try again.';
    case 'NetworkError': return 'Could not reach the server. Check your connection.';
    default: return err?.message || 'Something went wrong. Try again.';
  }
}

/**
 * Rules for a password a person chooses. The user pool's own minimum is 6, so that temporary passwords can be that short
 * (server/infrastructure cognito-stack), which makes these screens the place where 8 is required.
 */
export const PASSWORD_RULES: [string, (p: string) => boolean][] = [
  ['At least 8 characters', (p) => p.length >= 8],
  ['An uppercase letter', (p) => /[A-Z]/.test(p)],
  ['A lowercase letter', (p) => /[a-z]/.test(p)],
  ['A number', (p) => /\d/.test(p)],
];
export const passwordOk = (p: string) => PASSWORD_RULES.every(([, ok]) => ok(p));
