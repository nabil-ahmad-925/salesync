'use client';
import { useEffect, useState } from 'react';
import { confirmSignIn, signIn, type SignInOutput } from 'aws-amplify/auth';
import { DEV_BYPASS, authErrorMessage, configureAuth, getAccessToken, getRemember, passwordOk, safeNext, setRemember } from '@/lib/auth';
import { AuthCard, AuthForm, AuthInput, PasswordInput, PasswordRules, SubmitButton } from '@/components/AuthUI';
import { Loading } from '@/components/ui';
import { destinationAfterSignIn } from '@/lib/routing';

type Step =
  | { kind: 'signin' }
  | { kind: 'newPassword' }
  | { kind: 'totp' }
  | { kind: 'totpSetup'; secret: string; uri: string };

export default function LoginPage() {
  const [ready, setReady] = useState(false);
  const [next, setNext] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'signin' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRememberBox] = useState(true);
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState<string>();

  useEffect(() => {
    configureAuth();
    setRememberBox(getRemember());
    const q = new URLSearchParams(window.location.search);
    const dest = safeNext(q.get('next'));
    setNext(dest);
    if (q.get('reset') === '1') setInfo('Your password was changed. Sign in with the new one.');
    if (q.get('email')) setEmail(q.get('email')!);
    // Already signed in (or preview mode): go straight to where this person belongs.
    (async () => { if (DEV_BYPASS || (await getAccessToken())) window.location.replace(await destinationAfterSignIn(dest)); else setReady(true); })();
  }, []);

  // Straight to the right screen for this person (Companies, Team or Deals), or the page they had asked for.
  const finish = async () => window.location.replace(await destinationAfterSignIn(next));
  const resetUrl = () => `/forgot-password/?email=${encodeURIComponent(email.trim().toLowerCase())}&required=1`;

  // One place that reads Cognito's "what next" answer, used after every sign-in call.
  async function handle(out: SignInOutput): Promise<void> {
    if (out.isSignedIn || out.nextStep.signInStep === 'DONE') return finish();
    const s = out.nextStep;
    setError(undefined); setInfo(undefined); setCode('');
    switch (s.signInStep) {
      case 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED': setStep({ kind: 'newPassword' }); return;
      case 'CONFIRM_SIGN_IN_WITH_TOTP_CODE': setStep({ kind: 'totp' }); return;
      case 'CONTINUE_SIGN_IN_WITH_MFA_SELECTION': // the pool only offers authenticator apps, so pick it without asking
      case 'CONTINUE_SIGN_IN_WITH_MFA_SETUP_SELECTION':
        return handle(await confirmSignIn({ challengeResponse: 'TOTP' }));
      case 'CONTINUE_SIGN_IN_WITH_TOTP_SETUP': {
        const uri = s.totpSetupDetails.getSetupUri('Salesync', email.trim().toLowerCase()).toString();
        setStep({ kind: 'totpSetup', secret: s.totpSetupDetails.sharedSecret, uri }); return;
      }
      case 'RESET_PASSWORD': window.location.replace(resetUrl()); return;
      default: setError('This sign-in step is not supported here. Contact your admin.');
    }
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(undefined);
    try { await fn(); }
    catch (e) {
      const name = (e as { name?: string }).name;
      if (name === 'UserAlreadyAuthenticatedException') return finish();
      if (name === 'PasswordResetRequiredException') { window.location.replace(resetUrl()); return; }
      // An expired challenge session can't be continued: send the person back to the first step.
      if (step.kind !== 'signin' && /session is expired|Invalid session/i.test((e as Error).message ?? '')) { setStep({ kind: 'signin' }); setPassword(''); }
      setError(authErrorMessage(e));
    } finally { setBusy(false); }
  }

  const startOver = () => { setStep({ kind: 'signin' }); setPassword(''); setNewPw(''); setConfirmPw(''); setCode(''); setError(undefined); setInfo(undefined); };
  const back = <button type="button" className="linkish" onClick={startOver}>← Use a different account</button>;
  const codeInput = (
    <AuthInput id="code" label="6-digit code" icon="lock" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6}
      value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus required className="af-code" />
  );

  if (!ready) return <Loading />;

  if (step.kind === 'newPassword') return (
    <AuthCard title="Set your password" subtitle="You signed in with a temporary password. Choose a new one to finish setting up your account." footer={back}>
      <AuthForm error={error} onSubmit={() => run(async () => { await handle(await confirmSignIn({ challengeResponse: newPw })); })}>
        <PasswordInput id="new" label="New password" value={newPw} onChange={setNewPw} autoComplete="new-password" autoFocus />
        <PasswordInput id="confirm" label="Confirm new password" value={confirmPw} onChange={setConfirmPw} autoComplete="new-password" />
        <PasswordRules password={newPw} confirm={confirmPw} />
        <SubmitButton busy={busy} disabled={!passwordOk(newPw) || newPw !== confirmPw}>Set password and sign in</SubmitButton>
      </AuthForm>
    </AuthCard>
  );

  if (step.kind === 'totp') return (
    <AuthCard title="Two-step verification" subtitle="Enter the 6-digit code from your authenticator app." footer={back}>
      <AuthForm error={error} onSubmit={() => run(async () => { await handle(await confirmSignIn({ challengeResponse: code })); })}>
        {codeInput}
        <SubmitButton busy={busy} disabled={code.length !== 6}>Verify</SubmitButton>
      </AuthForm>
    </AuthCard>
  );

  if (step.kind === 'totpSetup') return (
    <AuthCard title="Set up two-step verification" subtitle="Your account needs an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password." footer={back}>
      <AuthForm error={error} onSubmit={() => run(async () => { await handle(await confirmSignIn({ challengeResponse: code })); })}>
        <ol className="auth-steps">
          <li>In your authenticator app, add an account and choose to enter a setup key. On a phone you can instead <a href={step.uri}>open this link</a>.</li>
          <li>Enter this key: <code className="auth-secret">{step.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            <button type="button" className="linkish" onClick={() => void navigator.clipboard?.writeText(step.secret)}>Copy</button></li>
          <li>Type the 6-digit code the app shows.</li>
        </ol>
        {codeInput}
        <SubmitButton busy={busy} disabled={code.length !== 6}>Verify and sign in</SubmitButton>
      </AuthForm>
    </AuthCard>
  );

  const forgotHref = `/forgot-password/${email.trim() ? `?email=${encodeURIComponent(email.trim().toLowerCase())}` : ''}`;
  return (
    <AuthCard title="Sign in" subtitle="Welcome back. Sign in to continue to Salesync.">
      <AuthForm error={error} info={info} onSubmit={() => {
        const u = email.trim().toLowerCase();
        if (!u || !password) { setError('Enter your email and password.'); return; }
        void run(async () => { setRemember(remember); await handle(await signIn({ username: u, password })); });
      }}>
        <AuthInput id="email" label="Email" icon="mail" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus={!email} required />
        <PasswordInput id="password" value={password} onChange={setPassword} autoComplete="current-password" autoFocus={!!email} />
        <div className="auth-row">
          <label className="auth-check"><input type="checkbox" checked={remember} onChange={(e) => setRememberBox(e.target.checked)} /> Remember me</label>
          <a href={forgotHref}>Forgot password?</a>
        </div>
        <SubmitButton busy={busy}>Sign in</SubmitButton>
      </AuthForm>
    </AuthCard>
  );
}
