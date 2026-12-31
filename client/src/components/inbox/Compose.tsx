'use client';
import { useCallback, useEffect, useState } from 'react';
import { del, get, patch, post } from '@/lib/api/client';
import { Button, ErrorBox, Field, Modal, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { toHtml, toText } from './util';
import type { EmailDraft, EmailTemplate } from '@shared/types/email';

const addresses = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
const bad = (s: string) => addresses(s).filter((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
const localInput = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

export function Compose({ draft, onClose, onDone }: { draft: Partial<EmailDraft>; onClose: () => void; onDone: (message?: string) => void }) {
  const a = useAction(); const [tpls, setTpls] = useState<EmailTemplate[]>([]);
  const [f, setF] = useState({ to: (draft.to ?? []).join(', '), cc: (draft.cc ?? []).join(', '), bcc: (draft.bcc ?? []).join(', '), subject: draft.subject ?? '', body: toText(draft.bodyHtml ?? ''), scheduledAt: draft.scheduledAt ? localInput(draft.scheduledAt) : '' });
  const [templateId, setTemplateId] = useState(draft.templateId ?? null); const [bcc, setBcc] = useState(!!draft.bcc?.length);
  // Kept after the first save, so a send that fails is retried on the same draft instead of making another.
  const [savedId, setSavedId] = useState(draft.id);
  useEffect(() => { get<{ items: EmailTemplate[] }>('/email-templates').then((r) => setTpls(r.items)).catch(() => undefined); }, []);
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
      {tpls.length > 0 && <Field label="Template"><select value="" onChange={(e) => { const t = tpls.find((x) => x.id === e.target.value); if (t) { setTemplateId(t.id); setF({ ...f, subject: f.subject || t.subject, body: f.body.trim() ? `${toText(t.bodyHtml)}\n${f.body}` : toText(t.bodyHtml) }); } }}><option value="">Insert a template…</option>{tpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
      <Field label="Message"><textarea rows={10} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} autoFocus={!!draft.to?.length} /></Field>
      <Field label="Send later (optional)"><input type="datetime-local" value={f.scheduledAt} onChange={(e) => setF({ ...f, scheduledAt: e.target.value })} /></Field>
      {wrong.length > 0 && <div className="muted" role="status">Not an email address: {wrong.join(', ')}</div>}
      <div className="actions">
        {savedId && <Button variant="danger" onClick={() => a.run(async () => { await del(`/inbox/drafts/${savedId}`); onDone('Draft discarded.'); })}>Discard</Button>}
        <div className="grow" /><Button onClick={onClose}>Close</Button>
        <Button busy={a.busy} disabled={wrong.length > 0} onClick={() => a.run(async () => { await save(); onDone('Draft saved.'); })}>Save draft</Button>
        <Button variant="primary" busy={a.busy} disabled={wrong.length > 0 || addresses(f.to).length === 0} onClick={() => a.run(async () => { const d = await save(); await post(`/inbox/drafts/${d.id}/send`); onDone(f.scheduledAt ? 'Email scheduled. It waits in the Outbox.' : 'Email is on its way. It waits in the Outbox until sent.'); })}>{f.scheduledAt ? 'Schedule' : 'Send'}</Button>
      </div>
    </Modal>
  );
}

const BLANK = { name: '', subject: '', body: '', isShared: true };
export function Templates({ onClose }: { onClose: () => void }) {
  const { me } = useMe(); const [items, setItems] = useState<EmailTemplate[]>([]); const [error, setError] = useState<unknown>(); const [f, setF] = useState(BLANK); const [editing, setEditing] = useState<string>();
  const load = useCallback(() => get<{ items: EmailTemplate[] }>('/email-templates').then((r) => setItems(r.items)).catch(setError), []);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); setError(undefined); } catch (e) { setError(e); } };
  const reset = () => { setF(BLANK); setEditing(undefined); };
  return (
    <Modal title="Email templates" onClose={onClose} wide><ErrorBox error={error} />
      {items.map((t) => <div key={t.id} className="tplrow"><div className="grow"><b>{t.name}</b> {t.isShared && <span className="chip">shared</span>}<div className="muted">{t.subject}</div></div>
        {t.ownerId === me.user.id ? <><Button small onClick={() => { setEditing(t.id); setF({ name: t.name, subject: t.subject, body: toText(t.bodyHtml), isShared: t.isShared }); }}>Edit</Button>
          <Button small variant="danger" onClick={() => confirm(`Delete template “${t.name}”?`) && act(async () => { await del(`/email-templates/${t.id}`); if (editing === t.id) reset(); })}>Delete</Button></>
          : <span className="muted">A teammate’s</span>}</div>)}
      <h4>{editing ? 'Edit template' : 'New template'}</h4>
      <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Subject"><input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
      <Field label="Body"><textarea rows={6} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
      <label><input type="checkbox" checked={f.isShared} onChange={(e) => setF({ ...f, isShared: e.target.checked })} /> Share with the team</label>
      <div className="actions"><Button onClick={onClose}>Close</Button><div className="grow" />{editing && <Button onClick={reset}>Cancel edit</Button>}<Button variant="primary" disabled={!f.name.trim()} onClick={() => act(async () => {
        const input = { name: f.name, subject: f.subject, bodyHtml: toHtml(f.body), isShared: f.isShared };
        if (editing) await patch(`/email-templates/${editing}`, input); else await post('/email-templates', input);
        reset();
      })}>{editing ? 'Save changes' : 'Save template'}</Button></div>
    </Modal>
  );
}
