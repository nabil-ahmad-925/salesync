'use client';
import { useEffect, useState } from 'react';
import { post } from '@/lib/api/client';
import { errorMessage } from '@/lib/hooks';

export default function OAuthCallback() {
  const [msg, setMsg] = useState('Finishing the connection…'); const [bad, setBad] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search); const saved = JSON.parse(sessionStorage.getItem('oauth') ?? 'null') as { provider: string; redirectUri: string; isShared: boolean; back?: string } | null;
    const code = q.get('code'); const state = q.get('state');
    if (q.get('error') || !code || !state || !saved) { setBad(true); setMsg(q.get('error_description') ?? q.get('error') ?? 'The sign-in was cancelled or expired. Start again from Settings.'); return; }
    sessionStorage.removeItem('oauth');
    post(`/integrations/${saved.provider}/callback`, { code, state, redirectUri: saved.redirectUri, isShared: saved.isShared })
      .then((r) => {
        const mail = (r as { email?: { id: string; setupPending?: boolean } }).email;
        // A new mailbox still has to be told what to sync, which happens in the Sales Inbox.
        window.location.replace(mail?.setupPending ? `/inbox/?setup=${mail.id}` : saved.back ?? '/settings/');
      }).catch((e) => { setBad(true); setMsg(errorMessage(e)); });
  }, []);
  return <div className={bad ? 'err' : 'empty'} role="status">{msg} {bad && <a href="/settings/">Back to settings</a>}</div>;
}
