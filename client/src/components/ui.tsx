'use client';
import { cloneElement, isValidElement, useId, useEffect, useState, type ReactNode, type ButtonHTMLAttributes, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ask } from '@/lib/feedback';
import { errorMessage } from '@/lib/hooks';
import { Icon, type IconName } from './icons';
import { useMe } from './AppShell';

export const Spinner = ({ size = 16 }: { size?: number }) => <span className="spin dark" style={{ width: size, height: size }} aria-hidden />;
export function Button({ variant, small, busy, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'danger' | 'ok'; small?: boolean; busy?: boolean }) {
  return <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy || undefined} className={`btn ${variant ?? ''} ${small ? 'sm' : ''} ${busy ? 'busy' : ''} ${p.className ?? ''}`}>{busy ? <><span className="btn-hold">{p.children}</span><Spinner size={small ? 13 : 16} /></> : p.children}</button>;
}
export function IconAction({ icon, label, href, onClick, danger, busy, disabled }: { icon: IconName; label: string; href?: string; onClick?: () => void; danger?: boolean; busy?: boolean; disabled?: boolean }) {
  const look = `iact ${danger ? 'danger' : ''}`;
  return href ? <a className={look} href={href} title={label} aria-label={label}><Icon name={icon} size={17} /></a>
    : <button type="button" className={look} title={label} aria-label={label} aria-busy={busy || undefined} disabled={disabled || busy} onClick={onClick}>{busy ? <Spinner size={15} /> : <Icon name={icon} size={17} />}</button>;
}
export const RowActions = ({ children }: { children: ReactNode }) => <div className="iacts">{children}</div>;
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';
const topOverlay = () => [...document.querySelectorAll('.overlay')].at(-1);
export function Modal({ title, onClose, children, wide, small, top, className, bare }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; small?: boolean; top?: boolean; className?: string; bare?: boolean }) {
  const box = useRef<HTMLDivElement>(null); const typed = useRef(false); const close = useRef(onClose); close.current = onClose;
  const leave = async () => { if (!typed.current || await ask('Discard what you entered?')) close.current(); };
  useEffect(() => {
    const el = box.current!; const before = document.activeElement as HTMLElement | null;
    if (!el.contains(before)) el.querySelector<HTMLElement>('.modal')?.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => {
      if (topOverlay() !== el) return;
      if (e.key === 'Escape') void leave();
      if (e.key !== 'Tab') return;
      const all = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent); const first = all[0]; const last = all.at(-1); const at = document.activeElement;
      if (e.shiftKey && (at === first || !el.contains(at))) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && at === last) { e.preventDefault(); first?.focus(); }
    };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); before?.focus?.({ preventScroll: true }); };
  }, []);
  return createPortal(
    <div ref={box} className={`overlay ${top ? 'top' : ''}`} onInput={(e) => { const t = e.target as Element; if (t.closest('.overlay') === box.current && !t.closest('[data-noguard]')) typed.current = true; }} onMouseDown={(e) => e.target === e.currentTarget && void leave()}>
      <div className={`modal ${wide ? 'wide' : ''} ${small ? 'small' : ''} ${className ?? ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        {!bare && <div className="modal-head"><h2>{title}</h2><button type="button" className="tbtn" aria-label="Close" onClick={onClose}><Icon name="x" size={18} /></button></div>}{children}</div>
    </div>, document.body);
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  const id = useId(); const input = isValidElement<{ id?: string }>(children) && typeof children.type === 'string' && ['input', 'select', 'textarea'].includes(children.type) ? children : null;
  return <div className="field" {...(input ? {} : { role: 'group', 'aria-label': label })}><label htmlFor={input ? input.props.id ?? id : undefined}>{label}</label>{input ? cloneElement(input, { id: input.props.id ?? id }) : children}</div>;
}
/** The box sits at the top of a form and Save at the bottom, so on a long form it is scrolled into view. */
export function ErrorBox({ error }: { error: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error && box.current?.closest('.modal')) box.current.scrollIntoView({ block: 'center' }); }, [error]);
  return error ? <div ref={box} className="err" role="alert">{errorMessage(error)}</div> : null;
}
export const Loading = ({ label = 'Loading…', small }: { label?: string; small?: boolean }) => <div className={small ? 'loading small' : 'loading'} role="status"><Spinner size={small ? 15 : 24} /><span>{label}</span></div>;
export const SkeletonRows = ({ rows = 6, height = 20 }: { rows?: number; height?: number }) => <div className="skel-rows" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i}><span className="skel" style={{ height, width: 18 }} /><span className="skel" style={{ height, width: `${34 - (i % 3) * 7}%` }} /><span className="skel" style={{ height, width: '18%' }} /><span className="skel" style={{ height, flex: 1 }} /></div>)}</div>;
export const SkeletonBoard = ({ columns = 4 }: { columns?: number }) => <div className="board" role="status" aria-label="Loading">{Array.from({ length: columns }, (_, c) => <div key={c} className="col"><div className="stagehead"><span className="skel" style={{ width: '60%', height: 18 }} /></div><div className="cbody">{Array.from({ length: 3 - (c % 3) }, (_, i) => <div key={i} className="skel" style={{ height: 82, marginBottom: 8 }} />)}</div></div>)}</div>;
export const Updating = ({ on, children }: { on: boolean; children: ReactNode }) => <div className={`updating ${on ? 'on' : ''}`} aria-busy={on}>{children}</div>;
export const Saving = ({ on }: { on: boolean }) => (on ? <span className="saving" role="status"><Spinner size={15} /> Saving…</span> : null);
export const NameOr = ({ name }: { name: string | undefined }) => (name === undefined ? <span className="skel inline" /> : <>{name || '–'}</>);
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map((t) => <button key={t.id} role="tab" className={t.id === value ? 'on' : ''} onClick={() => onChange(t.id)}>{t.label}</button>)}</div>;
}
export const Badge = ({ color, children }: { color?: string; children: ReactNode }) => <span className="badge" style={color ? { background: color } : undefined}>{children}</span>;
export const initials = (name?: string) => ((name ?? '').replace(/\[[^\]]*\]/g, '').trim() || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
export const Avatar = ({ name }: { name?: string }) => <span className="avatar" title={name}>{initials(name)}</span>;
export const money = (m?: { amount: number; currency: string } | null) => (m ? `${m.currency}\u00a0${m.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : '–');
export const dateTime = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–');
export const dateOnly = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '–');
/** nextActivityAt holds the activity's own date and time written as if UTC, so it must not shift to the viewer's zone. */
export const activityDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }) : '–');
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
