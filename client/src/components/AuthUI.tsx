'use client';
import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { PASSWORD_RULES } from '@/lib/auth';
import { Icon, type IconName } from './icons';

/** Page frame for every sign-in screen: logo bar on top, one centred card. */
export function AuthCard({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="auth">
      <header className="auth-top">
        <a href="/login/" className="auth-logo" aria-label="Salesync sign in">salesync</a>
        <span className="auth-top-note">New to Salesync? <b>Ask your admin for an invite</b></span>
      </header>
      <main className="auth-main">
        <div className="auth-card">
          <h1>{title}</h1>
          {subtitle && <p className="auth-sub">{subtitle}</p>}
          {children}
        </div>
        {footer && <div className="auth-foot">{footer}</div>}
      </main>
    </div>
  );
}

export function AuthForm({ onSubmit, error, info, children }: { onSubmit: () => void; error?: string; info?: string; children: ReactNode }) {
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };
  return (
    <form onSubmit={submit} noValidate>
      {error && <div className="auth-alert bad" role="alert"><Icon name="warning" size={17} />{error}</div>}
      {info && <div className="auth-alert good" role="status"><Icon name="check" size={17} />{info}</div>}
      {children}
    </form>
  );
}

/** A soft input box with an icon on the left and its label sitting inside, above the typed text. */
export function AuthInput({ id, label, icon, trailing, ...input }: { id: string; label: string; icon: IconName; trailing?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="af">
      <span className="af-ico"><Icon name={icon} size={19} /></span>
      <div className="af-body">
        <label htmlFor={id}>{label}</label>
        <input id={id} {...input} />
      </div>
      {trailing}
    </div>
  );
}

export function PasswordInput({ id, label = 'Password', value, onChange, autoComplete, autoFocus }: { id: string; label?: string; value: string; onChange: (v: string) => void; autoComplete: string; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <AuthInput id={id} label={label} icon="lock" type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} autoFocus={autoFocus} required
      trailing={<button type="button" className="af-btn" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} title={show ? 'Hide password' : 'Show password'}>
        <Icon name="eye" size={19} style={show ? undefined : { opacity: 0.55 }} /></button>} />
  );
}

/** Live checklist of the pool's password policy, plus the "passwords match" check. */
export function PasswordRules({ password, confirm }: { password: string; confirm: string }) {
  const rows: [string, boolean][] = [...PASSWORD_RULES.map(([l, ok]) => [l, ok(password)] as [string, boolean]), ['Both passwords match', password.length > 0 && password === confirm]];
  return (
    <ul className="pw-rules" aria-label="Password requirements">
      {rows.map(([l, ok]) => <li key={l} className={ok ? 'ok' : ''}><span className="dot" aria-hidden>{ok ? '✓' : ''}</span>{l}<span className="sr">{ok ? ' (met)' : ' (not met)'}</span></li>)}
    </ul>
  );
}

export function SubmitButton({ busy, children, disabled }: { busy: boolean; children: ReactNode; disabled?: boolean }) {
  return <button type="submit" className="auth-submit" disabled={busy || disabled} aria-busy={busy}>{busy ? <><span className="spin" aria-hidden />Please wait…</> : children}</button>;
}
