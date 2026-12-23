'use client';
import { useEffect, useState } from 'react';
import { configureAuth, getAccessToken } from '@/lib/auth';

                                                                                                                    
export default function Callback() {
  const [msg, setMsg] = useState('Signing you in…');
  useEffect(() => {
    configureAuth();
    let tries = 0;
    const t = setInterval(async () => {
      tries++;
      if (await getAccessToken()) { clearInterval(t); window.location.replace('/deals/'); }
      else if (tries > 20) { clearInterval(t); setMsg('Sign-in did not complete. Go back to the app and try again.'); }
    }, 500);
    return () => clearInterval(t);
  }, []);
  return <div className="empty">{msg}</div>;
}
