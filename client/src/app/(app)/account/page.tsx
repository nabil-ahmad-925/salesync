'use client';
import { useMemo, useState, type FormEvent } from 'react';
import { patch } from '@/lib/api/client';
import { DEV_BYPASS, authErrorMessage, changePassword, logoutEverywhere, passwordOk } from '@/lib/auth';
import { Button, ErrorBox, Field, useAction } from '@/components/ui';
import { PasswordRules } from '@/components/AuthUI';
import { useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';

/* My account: what every signed-in person can change about themselves. Email, role and status are their admin's to change. */
export default function Account() {
  useCrumbs('My account');
  return (
    <div style={{ maxWidth: 640 }}>
      <div className="bar"><h1>My account</h1></div>
      <Profile />
      <Password />
      <Sessions />
    </div>
  );
}

function Section({ title, intro, children }: { title: string; intro?: string; children: React.ReactNode }) {
  return (
    <section className="card" style={{ marginBottom: 16, padding: '16px 18px' }}>
      <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>{title}</h2>
      {intro && <p className="muted" style={{ margin: '0 0 12px' }}>{intro}</p>}
      {children}
    </section>
  );
}

function Profile() {
  const { me, refreshMe } = useMe();
  const [name, setName] = useState(me.user.name);
  const [picked, setTimezone] = useState<string | null>(null);
  const timezone = picked ?? me.user.timezone ?? ''; // follows the saved one until another is picked
  const [saved, setSaved] = useState(false);
  const a = useAction();
  const zones = useMemo(() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return []; } }, []);
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const changed = name.trim() !== me.user.name || timezone !== (me.user.timezone ?? '');
  const role = me.role?.name ? me.role.name.charAt(0).toUpperCase() + me.role.name.slice(1) : '–';
  return (
    <Section title="Profile">
      <ErrorBox error={a.error} />
      <Field label="Full name"><input value={name} maxLength={200} onChange={(e) => { setName(e.target.value); setSaved(false); }} /></Field>
      <div className="row">
        <Field label="Email"><input value={me.user.email} readOnly disabled title="Ask your admin if this needs to change" style={{ background: "#f4f4f7", color: "var(--muted)" }} /></Field>
        <Field label="Role"><input value={role} readOnly disabled title="Your admin sets your role" style={{ background: "#f4f4f7", color: "var(--muted)" }} /></Field>
      </div>
      <Field label="Time zone">
        <select value={timezone} onChange={(e) => { setTimezone(e.target.value); setSaved(false); }}>
          <option value="">Use my browser&apos;s ({browserZone})</option>
          {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
        </select>
      </Field>
      <p className="muted" style={{ fontSize: 12.5, margin: '0 0 4px' }}>Your email and role can only be changed by your company&apos;s admin.</p>
      <div className="actions">
        {saved && <span className="muted" role="status"><Icon name="check" size={14} /> Saved</span>}
        <Button variant="primary" busy={a.busy} disabled={!changed || !name.trim()} onClick={() => void a.run(async () => {
          await patch('/me', { name: name.trim(), timezone: timezone || browserZone }); await refreshMe(); setTimezone(null); setSaved(true);
        })}>Save</Button>
      </div>
    </Section>
  );
}

function Password() {
  const [current, setCurrent] = useState(''); const [next, setNext] = useState(''); const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string>(); const [done, setDone] = useState(false);
  const ready = current.length > 0 && passwordOk(next) && next === confirm;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!ready || busy) return;
    setBusy(true); setError(undefined); setDone(false);
    try {
      if (next === current) throw Object.assign(new Error('Choose a password different from your current one.'), { name: 'Same' });
      await changePassword(current, next);
      setCurrent(''); setNext(''); setConfirm(''); setDone(true);
    } catch (err) {
      const x = err as { name?: string; message?: string };
      // Cognito says "Incorrect username or password" when the current password is wrong.
      setError(x.name === 'NotAuthorizedException' && /incorrect/i.test(x.message ?? '') ? 'Your current password is not correct.' : authErrorMessage(err));
    } finally { setBusy(false); }
  };
  const pw = (label: string, value: string, set: (v: string) => void, auto: string) => (
    <Field label={label}><input type="password" value={value} autoComplete={auto} onChange={(e) => { set(e.target.value); setDone(false); }} style={{ width: '100%' }} /></Field>
  );
  return (
    <Section title="Password" intro="Changing it here keeps you signed in on this device.">
      <form onSubmit={(e) => void submit(e)}>
        {error && <div className="err" role="alert">{error}</div>}
        {done && <div className="notice" role="status"><Icon name="check" size={17} /><span>Your password has been changed.{DEV_BYPASS ? ' (Preview: nothing was sent.)' : ''}</span></div>}
        {pw('Current password', current, setCurrent, 'current-password')}
        <div className="row">{pw('New password', next, setNext, 'new-password')}{pw('Confirm new password', confirm, setConfirm, 'new-password')}</div>
        {(next || confirm) && <PasswordRules password={next} confirm={confirm} />}
        <div className="actions"><Button variant="primary" type="submit" busy={busy} disabled={!ready}>Change password</Button></div>
      </form>
    </Section>
  );
}

function Sessions() {
  const a = useAction();
  return (
    <Section title="Signed-in devices" intro="Lost a laptop or used a shared computer? Sign out everywhere, including here. Other devices lose access within the hour.">
      <ErrorBox error={a.error} />
      <div className="actions" style={{ justifyContent: 'flex-start', marginTop: 0 }}>
        <Button busy={a.busy} onClick={() => { if (confirm('Sign out of Salesync on every device, including this one?')) void a.run(logoutEverywhere); }}><Icon name="logout" size={15} /> Sign out everywhere</Button>
      </div>
    </Section>
  );
}
