import { oauthClient } from '../services';
import { badRequest } from '../http/errors';
import type { AccessToken } from './types';

export type OAuthProvider = 'google' | 'microsoft';
export type Kind = 'mail' | 'calendar';

const CONFIG = {
  google: {
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: { mail: ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.send'], calendar: ['https://www.googleapis.com/auth/calendar'] },
    base: ['openid', 'email'], extra: { access_type: 'offline', prompt: 'consent' },
  },
  microsoft: {
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: { mail: ['Mail.ReadWrite', 'Mail.Send'], calendar: ['Calendars.ReadWrite'] },
    base: ['openid', 'email', 'offline_access', 'User.Read'], extra: { prompt: 'select_account' },
  },
} as const;

export const scopesFor = (provider: OAuthProvider, kinds: Kind[]): string[] => [...CONFIG[provider].base, ...kinds.flatMap((k) => CONFIG[provider].scopes[k])];

export async function buildConnectUrl(provider: OAuthProvider, kinds: Kind[], redirectUri: string, state: string, loginHint?: string): Promise<string> {
  const { clientId } = await oauthClient(provider);
  const c = CONFIG[provider];
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopesFor(provider, kinds).join(' '), state, ...c.extra });
  if (loginHint) {
    q.set('login_hint', loginHint);   // the provider's sign-in opens with this account filled in
    if (provider === 'microsoft') q.delete('prompt');   // its account picker would ignore the hint
  }
  return `${c.authUrl}?${q}`;
}

async function tokenRequest(provider: OAuthProvider, params: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in: number; scope?: string }> {
  const { clientId, clientSecret } = await oauthClient(provider);
  const res = await fetch(CONFIG[provider].tokenUrl, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
  });
  if (!res.ok) throw badRequest(`${provider} rejected the sign-in: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number; scope?: string };
}

export async function exchangeCode(provider: OAuthProvider, code: string, redirectUri: string) {
  const t = await tokenRequest(provider, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  if (!t.refresh_token) throw badRequest('No refresh token was granted. Remove the app from your account permissions and connect again');
  const email = await fetchEmail(provider, t.access_token);
  return { refreshToken: t.refresh_token, accessToken: t.access_token, scopes: (t.scope ?? '').split(' ').filter(Boolean), email };
}

const tokens = new Map<string, AccessToken>();
                                                                                                             
export async function accessTokenFor(provider: OAuthProvider, refreshToken: string): Promise<string> {
  const hit = tokens.get(refreshToken);
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
  const t = await tokenRequest(provider, { grant_type: 'refresh_token', refresh_token: refreshToken });
  tokens.set(refreshToken, { token: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 });
  return t.access_token;
}

async function fetchEmail(provider: OAuthProvider, token: string): Promise<string> {
  const url = provider === 'google' ? 'https://openidconnect.googleapis.com/v1/userinfo' : 'https://graph.microsoft.com/v1.0/me';
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw badRequest('Could not read the account email');
  const j = (await res.json()) as { email?: string; mail?: string; userPrincipalName?: string };
  const email = j.email ?? j.mail ?? j.userPrincipalName;
  if (!email) throw badRequest('The account has no email address');
  return email.toLowerCase();
}
