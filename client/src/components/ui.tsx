'use client';
import { useEffect, useState, type ReactNode, type ButtonHTMLAttributes, useRef } from 'react';
import { errorMessage } from '@/lib/hooks';
import { useMe } from './AppShell';

export function Button({ variant, small, busy, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'danger' | 'ok'; small?: boolean; busy?: boolean }) {
  return <button {...p} disabled={p.disabled || busy} className={`btn ${variant ?? ''} ${small ? 'sm' : ''} ${p.className ?? ''}`}>{busy ? '…' : p.children}</button>;
}
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  // With one dialog opened over another, Escape closes only the top one.
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && box.current === [...document.querySelectorAll('.overlay')].at(-1) && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div ref={box} className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}><h2>{title}</h2>{children}</div>
    </div>
  );
}
export const Field = ({ label, children }: { label: string; children: ReactNode }) => <div className="field"><label>{label}</label>{children}</div>;
export const ErrorBox = ({ error }: { error: unknown }) => (error ? <div className="err" role="alert">{errorMessage(error)}</div> : null);
export const Loading = () => <div className="empty">Loading…</div>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map((t) => <button key={t.id} role="tab" className={t.id === value ? 'on' : ''} onClick={() => onChange(t.id)}>{t.label}</button>)}</div>;
}
export const Badge = ({ color, children }: { color?: string; children: ReactNode }) => <span className="badge" style={color ? { background: color } : undefined}>{children}</span>;
export const initials = (name?: string) => (name ?? '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
export const Avatar = ({ name }: { name?: string }) => <span className="avatar" title={name}>{initials(name)}</span>;
export const money = (m?: { amount: number; currency: string } | null) => (m ? `${m.currency}${m.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : '–');
export const dateTime = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–');
export const dateOnly = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '–');
/** nextActivityAt holds the activity's own date and time written as if UTC, so it must not shift to the viewer's zone. */
export const activityDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }) : '–');
/** A link to a record, or just its name for someone whose role cannot open that kind of record. */
export function DetailLink({ kind, id, children }: { kind: 'deals' | 'contacts' | 'organizations' | 'leads' | 'canvas'; id: string; children: ReactNode }) {
  const { can } = useMe();
  return can(`${kind}:read`) ? <a href={`/${kind}/${id}/`}>{children}</a> : <span>{children}</span>;
}

                                                                  
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(undefined);
    try { return await fn(); } catch (e) { setError(e); return undefined; } finally { setBusy(false); }
  };
  return { busy, error, run, setError };
}
export function useOpen(initial = false) { const [open, set] = useState(initial); return { open, show: () => set(true), hide: () => set(false) }; }
