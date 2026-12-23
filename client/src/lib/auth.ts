'use client';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signInWithRedirect, signOut } from 'aws-amplify/auth';

let configured = false;
                                                                                            
export function configureAuth(): void {
  if (configured || typeof window === 'undefined') return;
  const origin = window.location.origin;
  Amplify.configure({
    Auth: {
      Cognito: {
        userPoolId: process.env.NEXT_PUBLIC_USER_POOL_ID ?? '',
        userPoolClientId: process.env.NEXT_PUBLIC_USER_POOL_CLIENT_ID ?? '',
        loginWith: {
          oauth: {
            domain: process.env.NEXT_PUBLIC_COGNITO_DOMAIN ?? '',
            scopes: ['openid', 'email', 'profile'],
            redirectSignIn: [`${origin}/auth/callback/`],
            redirectSignOut: [`${origin}/`],
            responseType: 'code',
          },
        },
      },
    },
  });
  configured = true;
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
export const login = () => { configureAuth(); return signInWithRedirect(); };
export const logout = () => { configureAuth(); return signOut(); };
