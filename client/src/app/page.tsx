'use client';
import { useEffect } from 'react';
import { DEV_BYPASS, configureAuth, getAccessToken } from '@/lib/auth';
import { destinationAfterSignIn } from '@/lib/routing';

export default function Home() {
  useEffect(() => {
    configureAuth();
    (async () => {
      if (!DEV_BYPASS && !(await getAccessToken())) { window.location.replace('/login/'); return; }
      window.location.replace(await destinationAfterSignIn(null));
    })();
  }, []);
  return null;
}
