'use client';
import { useEffect, useState } from 'react';
import { post } from '@/lib/api/client';
import { DEV_BYPASS } from '@/lib/auth';
import { Button, ErrorBox, Field } from '@/components/ui';

type Target = { provider: 'google' | 'microsoft'; kinds: ('mail' | 'calendar')[]; shared: boolean; back: string };
const NAME = { google: 'Google', microsoft: 'Microsoft' };

/** Asks which account to connect, then hands over to Google or Microsoft, where the person signs in and allows access. */
export default function ConnectAccount() {
  const [target, setTarget] = useState<Target | null>(null); const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>();
  useEffect(() => {
    const q = new URLSearchParams(window.location.search); const back = q.get('back') ?? '';
    const kinds = (q.get('kinds') ?? '').split(',').filter((k): k is 'mail' | 'calendar' => k === 'mail' || k === 'calendar');
    setTarget({ provider: q.get('provider') === 'microsoft' ? 'microsoft' : 'google', kinds: kinds.length ? kinds : ['calendar'], shared: q.get('shared') === '1',
      back: ['/calendar/', '/inbox/', '/settings/'].includes(back) ? back : '/settings/' });
  }, []);
  if (!target) return null;
  const { provider, kinds, shared, back } = target;
  const what = kinds.includes('mail') ? (kinds.includes('calendar') ? 'email and calendar' : 'email') : 'calendar';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(undefined);
    try {
      const redirectUri = `${window.location.origin}/integrations/callback/`;
      const r = await post<{ url?: string }>(`/integrations/${provider}/connect-url`, { redirectUri, kinds, loginHint: email.trim() });
      if (!r?.url?.startsWith('https://')) throw new Error(DEV_BYPASS ? `This is the preview with made-up data, so it cannot open ${NAME[provider]}.` : `Salesync did not get a sign-in address from ${NAME[provider]}. Try again.`);
      sessionStorage.setItem('oauth', JSON.stringify({ provider, redirectUri, isShared: shared, back }));
      window.location.href = r.url;
    } catch (err) { setError(err); setBusy(false); }
  };

  return (
    <form className="card" style={{ maxWidth: 440, margin: '32px auto' }} onSubmit={submit}>
      <h2 style={{ marginTop: 0 }}>Connect {NAME[provider]} {what}</h2>
      <p className="muted">Enter the {NAME[provider]} account you want to sync. Next, {NAME[provider]} asks you to sign in and allow access. Salesync never sees your password.</p>
      <ErrorBox error={error} />
      <Field label={`${NAME[provider]} email address`}><input type="email" required autoFocus autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></Field>
      <div className="actions">
        <Button type="button" onClick={() => window.location.assign(back)}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!email.trim()}>Continue to {NAME[provider]}</Button>
      </div>
    </form>
  );
}
