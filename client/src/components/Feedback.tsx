'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { dismiss, pending, question, toasts } from '@/lib/feedback';
import { Button, Modal } from './ui';
import { Icon } from './icons';

function LoadingBar() {
  const busy = useSyncExternalStore(pending.subscribe, pending.get, () => 0) > 0;
  const [shown, setShown] = useState(false);
  useEffect(() => { const t = setTimeout(() => setShown(busy), busy ? 120 : 200); return () => clearTimeout(t); }, [busy]);
  return <div className={`loadbar ${shown ? 'on' : ''}`} role="progressbar" aria-label="Loading" aria-hidden={!shown}><i /></div>;
}
const none: never[] = [];
export function Feedback() {
  const list = useSyncExternalStore(toasts.subscribe, toasts.get, () => none);
  const q = useSyncExternalStore(question.subscribe, question.get, () => null);
  return <>
    <LoadingBar />
    <div className="toasts" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'bad' ? 'alert' : 'status'}><Icon name={t.kind === 'bad' ? 'warning' : 'check'} size={17} /><span>{t.text}</span><button aria-label="Dismiss" onClick={() => dismiss(t.id)}><Icon name="x" size={14} /></button></div>)}</div>
    {q && <Modal title="Please confirm" small top onClose={() => q.answer(false)}>
      <p className="asktext">{q.text}</p>
      <div className="actions"><Button onClick={() => q.answer(false)}>Cancel</Button><Button variant={q.danger ? 'danger' : 'primary'} autoFocus onClick={() => q.answer(true)}>{q.ok}</Button></div>
    </Modal>}
  </>;
}
