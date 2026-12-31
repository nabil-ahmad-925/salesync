'use client';
import { useEffect, useState } from 'react';
import { get, post } from '@/lib/api/client';
import { DEV_BYPASS } from '@/lib/auth';
import { Button, ErrorBox, Modal, useAction } from './ui';
import { Icon } from './icons';

export type MailProviderKey = 'google' | 'microsoft';
const NAME: Record<MailProviderKey, string> = { google: 'Google', microsoft: 'Microsoft' };
export const providerFor = (email: string): MailProviderKey | null => (/@(gmail|googlemail)\./i.test(email) ? 'google' : /@(outlook|hotmail|live|msn)\./i.test(email) ? 'microsoft' : null);

const PERMISSIONS: Record<MailProviderKey, string[]> = {
  google: ['Send email on your behalf.', 'See and edit your email labels.', 'Read, compose, and send emails from your Gmail account.'],
  microsoft: ['Send email as you.', 'Read and organise your mail folders.', 'Read and write your Outlook mail.'],
};

/** Step 1: what to allow on the provider's own screen, then off to that screen. */
export function PermissionStep({ email, provider: guessed, shared, onClose, onPreview }: { email: string; provider: MailProviderKey | null; shared: boolean; onClose: () => void; onPreview: () => void }) {
  const a = useAction(); const [provider, setProvider] = useState<MailProviderKey>(guessed ?? 'google');
  const next = () => a.run(async () => {
    const redirectUri = `${window.location.origin}/integrations/callback/`;
    const r = await post<{ url?: string; preview?: boolean }>(`/integrations/${provider}/connect-url`, { redirectUri, kinds: ['mail'], loginHint: email.trim() });
    // The preview has no real Google or Microsoft to go to, so it moves straight on to the next step.
    if (DEV_BYPASS && r?.preview) return onPreview();
    if (!r?.url?.startsWith('https://')) throw new Error(`Salesync did not get a sign-in address from ${NAME[provider]}. Try again.`);
    sessionStorage.setItem('oauth', JSON.stringify({ provider, redirectUri, isShared: shared, back: '/inbox/' }));
    window.location.href = r.url;
  });
  return (
    <Modal title="Connect email account" onClose={onClose}>
      <ErrorBox error={a.error} />
      <div className="consent">
        <h3>Enable all email permissions</h3>
        <p>Make sure you give Salesync&apos;s email sync <b>all email access permissions</b> to your {NAME[provider]} account in the next step.</p>
        {!guessed && <div className="seg" role="group" aria-label="Email provider">{(['google', 'microsoft'] as const).map((p) => <button key={p} className={provider === p ? 'on' : ''} aria-pressed={provider === p} onClick={() => setProvider(p)}>{NAME[p]}</button>)}</div>}
        <div className="consent-card" role="img" aria-label={`Preview of the ${NAME[provider]} permission screen with everything ticked`}>
          <span className="tag">PREVIEW</span>
          <div className="line"><span className="tick"><Icon name="check" size={13} /></span><span>Select all</span></div>
          {PERMISSIONS[provider].map((t) => <div key={t} className="line"><span className="dot" /><span className="grow">{t}</span><span className="tick"><Icon name="check" size={13} /></span></div>)}
        </div>
      </div>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} onClick={next}>Next</Button></div>
    </Modal>
  );
}

const PAST = [[0, 'Today'], [3, '3 days ago'], [7, '1 week ago'], [30, '1 month ago'], [90, '3 months ago'], [180, '6 months ago']] as const;
const dateOf = (days: number) => new Date(Date.now() - days * 86_400_000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** Step 2, after signing in: who sees the mail and how much of it to bring in. Nothing syncs until Start sync. */
export function SyncStep({ accountId, onBack, onClose, onStarted }: { accountId: string; onBack: () => void; onClose: () => void; onStarted: () => void }) {
  const a = useAction();
  const [visibility, setVisibility] = useState<'shared' | 'private'>('private'); const [pastDays, setPastDays] = useState(3);
  const [all, setAll] = useState(true); const [folders, setFolders] = useState<{ id: string; name: string }[]>(); const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    if (all || folders) return;
    void a.run(async () => setFolders((await get<{ items: { id: string; name: string }[] }>(`/integrations/accounts/${accountId}/folders`)).items));
  }, [all, folders, accountId]);
  const radio = (on: boolean, pick: () => void, label: React.ReactNode, hint?: string) => <label className="choice"><input type="radio" checked={on} onChange={pick} /><span><span className="t">{label}</span>{hint && <small>{hint}</small>}</span></label>;
  return (
    <Modal title="Connect email account" onClose={onClose} wide>
      <ErrorBox error={a.error} />
      <h3 className="sec">Visibility and sharing</h3>
      <p className="sublabel">Default email visibility</p>
      {radio(visibility === 'shared', () => setVisibility('shared'), <>Shared - visible to all</>, 'Everyone in your company who can see a Salesync record can read the emails linked to it.')}
      {radio(visibility === 'private', () => setVisibility('private'), <>Private <Icon name="lock" size={14} /></>, 'Email conversations are visible only to you, even when linked to Salesync records.')}
      <hr className="rule" />
      <h3 className="sec">Sync settings</h3>
      <div className="field" style={{ maxWidth: 360 }}><label htmlFor="past">Past sync start time</label>
        <select id="past" value={pastDays} onChange={(e) => setPastDays(Number(e.target.value))}>{PAST.map(([d, l]) => <option key={d} value={d}>{l} ({dateOf(d)})</option>)}</select></div>
      <p className="sublabel">Synced folders</p>
      {radio(all, () => setAll(true), 'Sync emails from all folders')}
      {radio(!all, () => setAll(false), 'Select folders to sync emails from')}
      {!all && <div className="folderlist">{!folders ? <span className="muted">Loading folders…</span> : folders.map((f) => <label key={f.id}><input type="checkbox" checked={picked.includes(f.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, f.id] : picked.filter((x) => x !== f.id))} /> {f.name}</label>)}</div>}
      <div className="actions">
        <Button onClick={onBack}><Icon name="chevronRight" size={15} style={{ transform: 'rotate(180deg)' }} /> Back</Button>
        <div style={{ flex: 1 }} />
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={a.busy} disabled={!all && picked.length === 0} onClick={() => a.run(async () => { await post(`/integrations/accounts/${accountId}/start-sync`, { visibility, pastDays, folders: all ? null : picked }); onStarted(); })}>Start sync</Button>
      </div>
    </Modal>
  );
}
