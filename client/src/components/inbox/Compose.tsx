'use client';
import { ask } from '@/lib/feedback';
import { useEffect, useState } from 'react';
import { del, get, patch, post } from '@/lib/api/client';
import { Button, ErrorBox, Field, Loading, Modal, useAction } from '@/components/ui';
import { toHtml, toText } from './util';
import type { EmailDraft, EmailTemplate } from '@shared/types/email';

const addresses = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
const bad = (s: string) => addresses(s).filter((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
const localInput = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

export function Compose({ draft, onClose, onDone }: { draft: Partial<EmailDraft>; onClose: () => void; onDone: (message?: string) => void }) {
  const a = useAction(); const [tpls, setTpls] = useState<EmailTemplate[] | null | 'failed'>(null); const [doing, setDoing] = useState('');
  const act = (key: string, fn: () => Promise<unknown>) => { setDoing(key); void a.run(fn); }; const going = (key: string) => a.busy && doing === key;
  const [f, setF] = useState({ to: (draft.to ?? []).join(', '), cc: (draft.cc ?? []).join(', '), bcc: (draft.bcc ?? []).join(', '), subject: draft.subject ?? '', body: toText(draft.bodyHtml ?? ''), scheduledAt: draft.scheduledAt ? localInput(draft.scheduledAt) : '' });
  const [templateId, setTemplateId] = useState(draft.templateId ?? null); const [bcc, setBcc] = useState(!!draft.bcc?.length);
  // Kept after the first save, so a send that fails is retried on the same draft instead of making another.
  const [savedId, setSavedId] = useState(draft.id);
  useEffect(() => { get<{ items: EmailTemplate[] }>('/email-templates').then((r) => setTpls(r.items)).catch(() => setTpls('failed')); }, []);
  const wrong = [...bad(f.to), ...bad(f.cc), ...bad(f.bcc)];
  const body = () => ({ to: addresses(f.to), cc: addresses(f.cc), bcc: addresses(f.bcc), subject: f.subject, bodyHtml: toHtml(f.body), templateId, scheduledAt: f.scheduledAt ? new Date(f.scheduledAt).toISOString() : null, ...(draft.links ? { links: draft.links } : {}) });
  const save = async () => {
    const d = savedId ? await patch<EmailDraft>(`/inbox/drafts/${savedId}`, body()) : await post<EmailDraft>('/inbox/drafts', { accountId: draft.accountId, ...body() });
    setSavedId(d.id); return d;
  };
  const field = (key: 'to' | 'cc' | 'bcc' | 'subject', label: string) => <Field label={label}><input value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} autoFocus={key === 'to' && !draft.to?.length} /></Field>;
  return (
    <Modal title={draft.id ? 'Edit draft' : 'New email'} onClose={onClose} wide><ErrorBox error={a.error} />
      {field('to', 'To')}{field('cc', 'Cc')}
      {bcc ? field('bcc', 'Bcc') : <button className="linkish" onClick={() => setBcc(true)}>Add Bcc</button>}
      {field('subject', 'Subject')}
      {tpls === null && <Loading small label="Loading your templates…" />}{tpls === 'failed' && <p className="muted">Your templates could not be loaded.</p>}
      {Array.isArray(tpls) && tpls.length > 0 && <Field label="Template"><select value="" onChange={(e) => { const t = tpls.find((x) => x.id === e.target.value); if (t) { setTemplateId(t.id); setF({ ...f, subject: f.subject || t.subject, body: f.body.trim() ? `${toText(t.bodyHtml)}\n${f.body}` : toText(t.bodyHtml) }); } }}><option value="">Insert a template…</option>{tpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
      <Field label="Message"><textarea rows={10} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} autoFocus={!!draft.to?.length} /></Field>
      <Field label="Send later (optional)"><input type="datetime-local" value={f.scheduledAt} onChange={(e) => setF({ ...f, scheduledAt: e.target.value })} /></Field>
      {wrong.length > 0 && <div className="muted" role="status">Not an email address: {wrong.join(', ')}</div>}
      <div className="actions">
        {savedId && <Button variant="danger" busy={going('discard')} disabled={a.busy} onClick={async () => { if (await ask('Discard this draft?')) act('discard', async () => { await del(`/inbox/drafts/${savedId}`); onDone('Draft discarded.'); }); }}>Discard</Button>}
        <div className="grow" /><Button onClick={onClose}>Close</Button>
        <Button busy={going('save')} disabled={a.busy || wrong.length > 0} onClick={() => act('save', async () => { await save(); onDone('Draft saved.'); })}>Save draft</Button>
        <Button variant="primary" busy={going('send')} disabled={a.busy || wrong.length > 0 || addresses(f.to).length === 0} onClick={() => act('send', async () => { const d = await save(); await post(`/inbox/drafts/${d.id}/send`); onDone(f.scheduledAt ? 'Email scheduled. It waits in the Outbox.' : 'Email is on its way. It waits in the Outbox until sent.'); })}>{f.scheduledAt ? 'Schedule' : 'Send'}</Button>
      </div>
    </Modal>
  );
}
