'use client';
import { useCallback, useEffect, useState } from 'react';
import { del, get, post } from '@/lib/api/client';
import { Button, ErrorBox, dateTime } from './ui';
import { useMe } from './AppShell';
import type { PublicEmailAccount, PublicCalendarAccount } from '@shared/types/accounts';
import type { z } from 'zod';

export type EmailAcct = z.infer<typeof PublicEmailAccount>;
export type CalAcct = z.infer<typeof PublicCalendarAccount>;
export interface Accounts { emailAccounts: EmailAcct[]; calendarAccounts: CalAcct[] }
export const useAccounts = () => {
  const [data, setData] = useState<Accounts | null>(null); const [error, setError] = useState<unknown>();
  const reload = useCallback(async () => { try { setData(await get<Accounts>('/integrations/accounts')); } catch (e) { setError(e); } }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, reload };
};

                                                                                                              
export async function connect(provider: 'google' | 'microsoft', kinds: ('mail' | 'calendar')[], isShared = false) {
  const redirectUri = `${window.location.origin}/integrations/callback/`;
  const { url } = await post<{ url: string }>(`/integrations/${provider}/connect-url`, { redirectUri, kinds });
  sessionStorage.setItem('oauth', JSON.stringify({ provider, redirectUri, isShared }));
  window.location.href = url;
}

export function ConnectedAccounts({ kinds }: { kinds: ('mail' | 'calendar')[] }) {
  const { can } = useMe(); const { data, error, reload } = useAccounts(); const [err, setErr] = useState<unknown>(); const [shared, setShared] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); await reload(); } catch (e) { setErr(e); } };
  const rows = [...(kinds.includes('mail') ? (data?.emailAccounts ?? []).map((a) => ({ ...a, kind: 'Mail' })) : []), ...(kinds.includes('calendar') ? (data?.calendarAccounts ?? []).map((a) => ({ ...a, kind: 'Calendar' })) : [])];
  return (
    <div className="card">
      <ErrorBox error={error ?? err} />
      {rows.length === 0 ? <p className="muted">Nothing connected yet.</p> : <table className="table"><thead><tr><th>Account</th><th>Type</th><th>Provider</th><th>Status</th><th>Last sync</th><th /></tr></thead><tbody>
        {rows.map((a) => <tr key={`${a.kind}${a.id}`}><td>{a.address}{a.isShared && <span className="chip">shared</span>}</td><td>{a.kind}</td><td>{a.provider}</td>
          <td>{a.status === 'connected' ? 'Connected' : <span style={{ color: '#b91c1c' }}>{a.status}{a.statusMessage ? `: ${a.statusMessage}` : ''}</span>}</td><td>{dateTime(a.lastSyncAt)}</td>
          <td><Button small variant="danger" onClick={() => confirm(`Disconnect ${a.address}?`) && run(() => del(`/integrations/accounts/${a.id}`))}>Disconnect</Button></td></tr>)}</tbody></table>}
      <div className="actions" style={{ justifyContent: 'flex-start' }}>
        <Button onClick={() => run(() => connect('google', kinds, shared))}>Connect Google</Button><Button onClick={() => run(() => connect('microsoft', kinds, shared))}>Connect Microsoft</Button>
        {can('settings:manage') && kinds.includes('mail') && <label><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Shared mailbox (visible to the team)</label>}
      </div>
      <p className="muted" style={{ fontSize: 12 }}>IMAP, SMTP and CalDAV accounts are not supported yet.</p>
    </div>
  );
}
