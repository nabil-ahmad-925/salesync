'use client';
import { useEffect, useState } from 'react';
import { ErrorBox, Loading, Button } from '@/components/ui';
import { useAccounts } from '@/components/Accounts';
import { PermissionStep, SyncStep, providerFor, type MailProviderKey } from '@/components/ConnectEmail';
import { SubItem, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Icon, type IconName } from '@/components/icons';
import { FOLDERS, Mailbox } from '@/components/inbox/Mailbox';

export default function Inbox() {
  const { data: accts, error: acctErr, reload: reloadAccts } = useAccounts();
  useCrumbs('Sales Inbox');
  if (!accts) return acctErr ? <ErrorBox error={acctErr} /> : <Loading />;
  const accounts = accts.emailAccounts;
  // Until a mailbox of yours has been told what to sync, this is still the welcome screen.
  if (accounts.every((a) => a.setupPending)) return <InboxWelcome error={acctErr} pending={accounts[0]} onChanged={reloadAccts} />;
  return <Mailbox accounts={accounts} reload={reloadAccts} />;
}

const FAQ: [IconName, string, string][] = [
  ['sync', 'How does two-way email sync work?', 'Salesync checks your connected mailbox about every two minutes. Mail you send or receive here or in your own mail app shows up in both places.'],
  ['lock', 'Can I control which emails are private or shared with my team?', 'Yes. A conversation stays private to the mailbox owner until you link it to a deal, lead, contact or organization. Once linked, teammates who can see that record can read it.'],
  ['mail', 'Which email providers can I connect?', 'Google (Gmail and Google Workspace) and Microsoft (Outlook and Microsoft 365). Other IMAP mailboxes are not supported yet.'],
];

                                                                               
function InboxWelcome({ error, pending, onChanged }: { error: unknown; pending?: { id: string; address: string; provider: string }; onChanged: () => Promise<void> }) {
  const { me, can } = useMe(); const [email, setEmail] = useState(me.user.email); const [shared, setShared] = useState(false);
  const [step, setStep] = useState<'permissions' | 'sync' | null>(null);
  // Coming back from Google or Microsoft lands on /inbox/?setup=<mailbox>, which opens the second step.
  useEffect(() => { if (pending && new URLSearchParams(window.location.search).get('setup')) { setStep('sync'); window.history.replaceState(null, '', '/inbox/'); } }, [pending?.id]);
  const address = pending?.address ?? email;
  const guess: MailProviderKey | null = pending ? (pending.provider === 'microsoft' ? 'microsoft' : 'google') : providerFor(email);
  return (
    <SubLayout nav={<>
      <button className="btn primary" disabled style={{ width: '100%', justifyContent: 'center', padding: 10, marginBottom: 8, opacity: 0.55 }}><Icon name="plus" size={16} /> New email</button>
      {FOLDERS.map(([f, ic, l]) => <SubItem key={f} icon={ic} on={f === 'inbox'}>{l}</SubItem>)}
    </>}>
      <ErrorBox error={error} />
      {pending && <div className="banner"><Icon name="mail" size={22} /><div className="grow"><b>{pending.address} is connected.</b><div>Choose what to sync to start seeing your email here.</div></div>
        <Button variant="primary" onClick={() => setStep('sync')}>Start sync</Button></div>}
      {step === 'permissions' && <PermissionStep email={address} provider={guess} shared={shared} onClose={() => setStep(null)} onPreview={() => void onChanged().then(() => setStep('sync'))} />}
      {step === 'sync' && pending && <SyncStep accountId={pending.id} onBack={() => setStep('permissions')} onClose={() => setStep(null)} onStarted={() => { setStep(null); void onChanged(); }} />}
      <div className="hero">
        <div style={{ display: 'flex', gap: 40, alignItems: 'center' }}>
          <div style={{ flex: 1 }}>
            <h1>Close deals faster with better email. Smart, secure, configurable <b>Sales Inbox.</b></h1>
            {can('inbox:own') ? <>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Your email address" style={{ width: 340, maxWidth: '100%', margin: '26px 0 10px', display: 'block', padding: '10px 12px' }} />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button className="btn primary" disabled={!/^\S+@\S+\.\S+$/.test(email.trim())} onClick={() => setStep('permissions')}>Get started</button>
                <a className="btn" href="#faq"><Icon name="info" size={16} /> How it works</a>
              </div>
              <label className="muted" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, fontSize: 13 }}><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Shared mailbox (the whole team can see it)</label>
            </> : <p className="muted">Your role cannot connect a mailbox. Ask an admin.</p>}
          </div>
          <svg width="300" height="260" viewBox="0 0 300 260" aria-hidden="true" style={{ flex: 'none' }}>
            <circle cx="140" cy="130" r="100" fill="none" stroke="#a89ff0" strokeWidth="2" /><circle cx="205" cy="55" r="8" fill="#6c5ce7" /><circle cx="40" cy="130" r="5" fill="#fff" stroke="#a89ff0" strokeWidth="2" /><circle cx="150" cy="230" r="7" fill="#c9c3f5" />
            <rect x="165" y="95" width="95" height="75" rx="8" fill="#b7aef5" /><path d="M165 103l47 35 48-35" fill="none" stroke="#7d6fe6" strokeWidth="3" /><rect x="185" y="62" width="55" height="55" rx="4" fill="#fff" /><path d="M200 90l12-12M214 80l3 3M204 76l2 2" stroke="#6c5ce7" strokeWidth="3" strokeLinecap="round" />
            <circle cx="250" cy="160" r="22" fill="#5b4fe0" /><path d="M241 160a9 9 0 0 1 15-6M259 160a9 9 0 0 1-15 6M256 148v6h-6M244 172v-6h6" stroke="#fff" strokeWidth="3" fill="none" strokeLinecap="round" />
          </svg>
        </div>
        <div className="feats">
          {([['link', 'Powerful features', 'Link emails to deals, leads and contacts, and reuse your email templates.'], ['sparkle', 'Enhanced tools', 'See every email next to the deal or lead it belongs to, in its History.'], ['team', 'Team Inbox', 'Connect a shared mailbox so the whole team works the same conversations.'], ['lock', 'Secure and private', 'You decide who can see your emails. Mailbox credentials stay on the server.']] as [IconName, string, string][]).map(([i, t, d]) =>
            <div key={t}><div className="ic"><Icon name={i} size={34} /></div><b>{t}</b><p>{d}</p></div>)}
        </div>
      </div>
      <div className="faq" id="faq"><h2>Frequently asked questions</h2>
        {FAQ.map(([i, q, a], n) => <details key={q} open={n === 0}><summary><Icon name={i} size={16} style={{ verticalAlign: -3, marginRight: 8 }} />{q}</summary><p style={{ margin: '10px 0 0 24px' }}>{a}</p></details>)}
      </div>
    </SubLayout>
  );
}
