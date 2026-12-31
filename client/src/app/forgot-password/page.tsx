'use client';
import { useEffect, useState } from 'react';
import { confirmResetPassword, resetPassword } from 'aws-amplify/auth';
import { authErrorMessage, configureAuth, passwordOk } from '@/lib/auth';
import { AuthCard, AuthForm, AuthInput, PasswordInput, PasswordRules, SubmitButton } from '@/components/AuthUI';

export default function ForgotPasswordPage() {
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState<string>();
  const [required, setRequired] = useState(false);

  useEffect(() => {
    configureAuth();
    const q = new URLSearchParams(window.location.search);
    if (q.get('email')) setEmail(q.get('email')!);
    if (q.get('required') === '1') setRequired(true);
  }, []);

  const u = email.trim().toLowerCase();

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(undefined);
    try { await fn(); } catch (e) { setError(authErrorMessage(e)); } finally { setBusy(false); }
  }

  // The user pool hides whether an email exists, so the message is the same either way.
  const sendCode = (again: boolean) => run(async () => {
    const out = await resetPassword({ username: u });
    const where = out.nextStep.codeDeliveryDetails?.destination;
    setInfo(`${again ? 'A new code was sent' : 'If an account exists for this email, a code was sent'}${where ? ` to ${where}` : ''}. It can take a minute to arrive.`);
    setStep('code');
  });

  const back = <a href={`/login/${u ? `?email=${encodeURIComponent(u)}` : ''}`}>← Back to sign in</a>;

  if (step === 'code') return (
    <AuthCard title="Choose a new password" subtitle={<>Enter the code we emailed to <strong>{u}</strong>, then pick a new password.</>} footer={back}>
      <AuthForm error={error} info={info} onSubmit={() => run(async () => {
        await confirmResetPassword({ username: u, confirmationCode: code.trim(), newPassword: pw });
        window.location.replace(`/login/?reset=1&email=${encodeURIComponent(u)}`);
      })}>
        <AuthInput id="code" label="Code from the email" icon="mail" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\s/g, ''))} autoFocus required />
        <PasswordInput id="new" label="New password" value={pw} onChange={setPw} autoComplete="new-password" />
        <PasswordInput id="confirm" label="Confirm new password" value={confirmPw} onChange={setConfirmPw} autoComplete="new-password" />
        <PasswordRules password={pw} confirm={confirmPw} />
        <SubmitButton busy={busy} disabled={!code.trim() || !passwordOk(pw) || pw !== confirmPw}>Change password</SubmitButton>
        <div className="auth-row center">
          <button type="button" className="linkish" disabled={busy} onClick={() => void sendCode(true)}>Send a new code</button>
          <span className="muted">·</span>
          <button type="button" className="linkish" onClick={() => { setStep('email'); setCode(''); setError(undefined); setInfo(undefined); }}>Use a different email</button>
        </div>
      </AuthForm>
    </AuthCard>
  );

  return (
    <AuthCard title={required ? 'Reset your password' : 'Forgot password?'}
      subtitle={required ? 'Your admin requires a new password before you sign in. We will email you a code.' : 'Enter your work email and we will send you a code to reset it.'} footer={back}>
      <AuthForm error={error} onSubmit={() => {
        if (!/^\S+@\S+\.\S+$/.test(u)) { setError('Enter a valid email address.'); return; }
        void sendCode(false);
      }}>
        <AuthInput id="email" label="Email" icon="mail" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
        <SubmitButton busy={busy}>Send code</SubmitButton>
      </AuthForm>
    </AuthCard>
  );
}
