'use client';
import { useCallback, useEffect, useState } from 'react';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { Button, Empty, ErrorBox, Field, Loading, Modal, dateTime, useAction } from '@/components/ui';
import { useAccounts } from '@/components/Accounts';
import { PermissionStep, SyncStep, providerFor, type MailProviderKey } from '@/components/ConnectEmail';
import { SubItem, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Icon, type IconName } from '@/components/icons';
import { RecordPicker } from '@/components/RecordPicker';
import type { EmailDraft, EmailMessage, EmailThread } from '@shared/types/email';
import type { RecordLinks } from '@shared/types/primitives';

type Folder = 'inbox' | 'drafts' | 'outbox' | 'sent' | 'archive';
type Msg = EmailMessage & { bodyHtml: string };
interface Template { id: string; name: string; subject: string; bodyHtml: string; isShared: boolean }
const sentRow = (m: EmailMessage): EmailThread => ({ id: m.threadId, subject: m.subject, snippet: m.snippet, lastMessageAt: m.sentAt, participants: m.to, isUnread: false } as unknown as EmailThread);

export default function Inbox() {
  const { data: accts, error: acctErr, reload: reloadAccts } = useAccounts();
  const [accountId, setAccountId] = useState(''); const [folder, setFolder] = useState<Folder>('inbox');
  const [threads, setThreads] = useState<EmailThread[]>([]); const [drafts, setDrafts] = useState<EmailDraft[]>([]); const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null); const [compose, setCompose] = useState<Partial<EmailDraft> | null>(null); const [error, setError] = useState<unknown>(); const [showTpl, setShowTpl] = useState(false);
  const accounts = accts?.emailAccounts ?? [];
  useEffect(() => { if (!accountId && accounts[0]) setAccountId(accounts[0].id); }, [accounts, accountId]);
  const load = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      if (folder === 'drafts' || folder === 'outbox') setDrafts((await get<Page<EmailDraft>>('/inbox/drafts')).items);
      else { const r = await get<{ items: (EmailThread | EmailMessage)[] }>('/inbox/threads', { folder, accountId }); setThreads(folder === 'sent' ? (r.items as EmailMessage[]).map(sentRow) : (r.items as EmailThread[])); }
      setError(undefined);
    } catch (e) { setError(e); } finally { setLoading(false); }
  }, [accountId, folder]);
  useEffect(() => { void load(); }, [load]);

  useCrumbs('Sales Inbox');
  if (!accts) return acctErr ? <ErrorBox error={acctErr} /> : <Loading />;
  // Until a mailbox of yours has been told what to sync, this is still the welcome screen.
  if (accounts.every((a) => a.setupPending)) return <InboxWelcome error={acctErr} pending={accounts[0]} onChanged={reloadAccts} />;
  const outbox = drafts.filter((d) => d.status !== 'draft'); const plain = drafts.filter((d) => d.status === 'draft');
  const rows = folder === 'outbox' ? outbox : plain;
  return (
    <SubLayout nav={<>
      <Button variant="primary" onClick={() => setCompose({ accountId, to: [], subject: '', bodyHtml: '' })}><Icon name="plus" size={16} /> New email</Button>
      {([['inbox', 'inbox', 'Inbox'], ['drafts', 'note', 'Drafts'], ['outbox', 'logout', 'Outbox'], ['sent', 'mail', 'Sent'], ['archive', 'archive', 'Archive']] as [Folder, IconName, string][]).map(([f, ic, l]) =>
        <SubItem key={f} icon={ic} on={folder === f} onClick={() => { setFolder(f); setOpen(null); }}>{l}</SubItem>)}
      <div className="grp">Integrations</div><SubItem icon="settings" href="/settings/">Mailboxes</SubItem>
    </>}>
      <div className="bar">
        <select value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label="Mailbox">{accounts.map((a) => <option key={a.id} value={a.id}>{a.address}{a.isShared ? ' (shared)' : ''}</option>)}</select>
        <div className="grow" /><Button small onClick={() => setShowTpl(true)}>Templates</Button><Button small onClick={() => reloadAccts().then(load)}>Refresh</Button></div>
      <ErrorBox error={error} />
      {accounts.find((a) => a.id === accountId)?.status !== 'connected' && <div className="err">This mailbox needs to be reconnected: {accounts.find((a) => a.id === accountId)?.statusMessage ?? 'sync failed'}. Use Settings → Integrations.</div>}
      <div className="grid2" style={{ gridTemplateColumns: open ? '1fr 1.4fr' : '1fr' }}>
        <div>
          {loading ? <Loading /> : (folder === 'drafts' || folder === 'outbox')
            ? (rows.length === 0 ? <Empty>{folder === 'outbox' ? 'Nothing waiting to be sent.' : 'No drafts.'}</Empty> : <table className="table"><tbody>{rows.map((d) => <tr key={d.id} style={{ cursor: 'pointer' }} onClick={() => d.status === 'draft' || d.status === 'failed' ? setCompose(d) : undefined}>
              <td>{d.subject || '(no subject)'}</td><td>{d.to.join(', ')}</td><td><span className="chip">{d.status}</span>{d.error && <span style={{ color: '#b91c1c' }}> {d.error}</span>}</td><td>{d.scheduledAt ? `Sends ${dateTime(d.scheduledAt)}` : ''}</td></tr>)}</tbody></table>)
            : (threads.length === 0 ? <Empty>No messages here.</Empty> : <table className="table"><tbody>{threads.map((t) => <tr key={t.id + t.lastMessageAt} onClick={() => setOpen(t.id)} style={{ cursor: 'pointer', fontWeight: t.isUnread ? 700 : 400, background: open === t.id ? '#eff6ff' : undefined }}>
              <td>{t.participants?.map((p) => p.name || p.email).join(', ')}</td><td>{t.subject || '(no subject)'}<div className="muted" style={{ fontWeight: 400 }}>{t.snippet}</div></td><td>{folder !== 'sent' && t.links && Object.values(t.links).some((x) => x.length) ? <span className="chip" title="Linked, so visible to the team">linked</span> : ''}</td><td>{dateTime(t.lastMessageAt)}</td></tr>)}</tbody></table>)}
        </div>
        {open && <ThreadView id={open} onClose={() => setOpen(null)} onChanged={load} onReply={(m) => setCompose(m)} accountId={accountId} />}
      </div>
      {compose && <Compose draft={compose} onClose={() => setCompose(null)} onDone={() => { setCompose(null); void load(); }} />}
      {showTpl && <Templates onClose={() => setShowTpl(false)} />}
    </SubLayout>
  );
}

function ThreadView({ id, onClose, onChanged, onReply, accountId }: { id: string; onClose: () => void; onChanged: () => void; onReply: (d: Partial<EmailDraft>) => void; accountId: string }) {
  const [data, setData] = useState<{ thread: EmailThread; messages: Msg[] } | null>(null); const [error, setError] = useState<unknown>(); const [linking, setLinking] = useState(false);
  const reload = useCallback(async () => { try { setData(await get(`/inbox/threads/${id}`)); setError(undefined); } catch (e) { setError(e); } }, [id]);
  useEffect(() => { setData(null); void reload(); }, [reload]);
  if (!data) return <div className="card">{error ? <ErrorBox error={error} /> : <Loading />}</div>;
  const { thread, messages } = data; const last = messages.at(-1);
  return (
    <div className="card"><div className="bar"><h3 style={{ margin: 0 }}>{thread.subject}</h3><div className="grow" />
      <Button small onClick={() => setLinking(true)}>Link to records</Button>
      <Button small onClick={async () => { await post(`/inbox/threads/${id}/archive`, { archive: thread.folder === 'inbox' }); onChanged(); onClose(); }}>{thread.folder === 'inbox' ? 'Archive' : 'Move to inbox'}</Button>
      {last && <Button small variant="primary" onClick={() => onReply({ accountId, to: [last.direction === 'inbound' ? last.from.email : (last.to[0]?.email ?? '')], subject: /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`, bodyHtml: '', links: thread.links })}>Reply</Button>}
      <Button small onClick={onClose} aria-label="Close thread">✕</Button></div>
      <ErrorBox error={error} />
      {messages.map((m) => <div key={m.id} style={{ borderTop: '1px solid #e5e7eb', padding: '8px 0' }}><div className="muted" style={{ fontSize: 12 }}>{m.from.name || m.from.email} → {m.to.map((t) => t.email).join(', ')} · {dateTime(m.sentAt)}</div>
        {                                                                                                  }
        <iframe title={`Message from ${m.from.email}`} sandbox="" srcDoc={m.bodyHtml || `<p>${m.snippet}</p>`} style={{ width: '100%', minHeight: 180, border: 0 }} /></div>)}
      {linking && <LinkModal links={thread.links} onClose={() => setLinking(false)} onSave={async (links) => { try { await post(`/inbox/threads/${id}/link`, { links }); setLinking(false); await reload(); onChanged(); } catch (e) { setError(e); setLinking(false); } }} />}
    </div>
  );
}

function LinkModal({ links, onClose, onSave }: { links: RecordLinks; onClose: () => void; onSave: (l: RecordLinks) => void }) {
  const [contact, setContact] = useState<{ id: string; name: string } | null>(null); const [org, setOrg] = useState<{ id: string; name: string } | null>(null); const [dealId, setDealId] = useState('');
  const next: RecordLinks = { ...links, contactIds: contact ? [...new Set([...links.contactIds, contact.id])] : links.contactIds, organizationIds: org ? [...new Set([...links.organizationIds, org.id])] : links.organizationIds, dealIds: dealId.trim() ? [...new Set([...links.dealIds, dealId.trim()])] : links.dealIds };
  return <Modal title="Link thread to records" onClose={onClose}><p className="muted">Linked threads are visible to everyone who can see those records. Currently linked: {links.contactIds.length} contacts, {links.organizationIds.length} organizations, {links.leadIds.length} leads, {links.dealIds.length} deals.</p>
    <RecordPicker label="Contact" kind="contacts" value={contact} onChange={setContact} /><RecordPicker label="Organization" kind="organizations" value={org} onChange={setOrg} />
    <Field label="Deal id (from the deal page URL)"><input value={dealId} onChange={(e) => setDealId(e.target.value)} /></Field>
    <div className="actions"><Button onClick={() => onSave({ contactIds: [], organizationIds: [], leadIds: [], dealIds: [] })} variant="danger">Unlink all</Button><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onSave(next)}>Save links</Button></div></Modal>;
}

function Compose({ draft, onClose, onDone }: { draft: Partial<EmailDraft>; onClose: () => void; onDone: () => void }) {
  const a = useAction(); const [tpls, setTpls] = useState<Template[]>([]);
  const [f, setF] = useState({ to: (draft.to ?? []).join(', '), cc: (draft.cc ?? []).join(', '), subject: draft.subject ?? '', bodyHtml: draft.bodyHtml ?? '', scheduledAt: draft.scheduledAt ? draft.scheduledAt.slice(0, 16) : '' });
  useEffect(() => { get<{ items: Template[] }>('/email-templates').then((r) => setTpls(r.items)).catch(() => undefined); }, []);
  const list = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = () => ({ to: list(f.to), cc: list(f.cc), subject: f.subject, bodyHtml: /<\w+[^>]*>/.test(f.bodyHtml) ? f.bodyHtml : f.bodyHtml.split('\n').map((l) => `<p>${esc(l)}</p>`).join(''), scheduledAt: f.scheduledAt ? new Date(f.scheduledAt).toISOString() : null, ...(draft.links ? { links: draft.links } : {}) });
  const save = async () => draft.id ? patch<EmailDraft>(`/inbox/drafts/${draft.id}`, body()) : post<EmailDraft>('/inbox/drafts', { accountId: draft.accountId, ...body() });
  return <Modal title={draft.id ? 'Edit draft' : 'New message'} onClose={onClose} wide><ErrorBox error={a.error} />
    {tpls.length > 0 && <Field label="Template"><select value="" onChange={(e) => { const t = tpls.find((x) => x.id === e.target.value); if (t) setF({ ...f, subject: f.subject || t.subject, bodyHtml: t.bodyHtml }); }}><option value="">Insert template…</option>{tpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
    <Field label="To (comma separated)"><input value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field><Field label="Cc"><input value={f.cc} onChange={(e) => setF({ ...f, cc: e.target.value })} /></Field>
    <Field label="Subject"><input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
    <Field label="Message"><textarea rows={10} value={f.bodyHtml} onChange={(e) => setF({ ...f, bodyHtml: e.target.value })} /></Field>
    <Field label="Send later (optional)"><input type="datetime-local" value={f.scheduledAt} onChange={(e) => setF({ ...f, scheduledAt: e.target.value })} /></Field>
    <div className="actions">{draft.id && <Button variant="danger" onClick={() => a.run(async () => { await del(`/inbox/drafts/${draft.id}`); onDone(); })}>Discard</Button>}<div className="grow" /><Button onClick={onClose}>Close</Button>
      <Button busy={a.busy} onClick={() => a.run(async () => { await save(); onDone(); })}>Save draft</Button>
      <Button variant="primary" busy={a.busy} disabled={list(f.to).length === 0} onClick={() => a.run(async () => { const d = await save(); await post(`/inbox/drafts/${d.id}/send`); onDone(); })}>{f.scheduledAt ? 'Schedule' : 'Send'}</Button></div></Modal>;
}

function Templates({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<Template[]>([]); const [error, setError] = useState<unknown>(); const [f, setF] = useState({ name: '', subject: '', bodyHtml: '', isShared: true });
  const load = useCallback(() => get<{ items: Template[] }>('/email-templates').then((r) => setItems(r.items)).catch(setError), []);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); setError(undefined); } catch (e) { setError(e); } };
  return <Modal title="Email templates" onClose={onClose} wide><ErrorBox error={error} />
    {items.map((t) => <div key={t.id} className="card" style={{ marginBottom: 6 }}><strong>{t.name}</strong> {t.isShared && <span className="chip">shared</span>}<div className="muted">{t.subject}</div><Button small variant="danger" onClick={() => act(() => del(`/email-templates/${t.id}`))}>Delete</Button></div>)}
    <h4>New template</h4><Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Subject"><input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
    <Field label="Body (HTML or plain text)"><textarea rows={6} value={f.bodyHtml} onChange={(e) => setF({ ...f, bodyHtml: e.target.value })} /></Field>
    <label><input type="checkbox" checked={f.isShared} onChange={(e) => setF({ ...f, isShared: e.target.checked })} /> Share with the team</label>
    <div className="actions"><Button variant="primary" disabled={!f.name.trim()} onClick={() => act(async () => { await post('/email-templates', f); setF({ name: '', subject: '', bodyHtml: '', isShared: true }); })}>Save template</Button></div></Modal>;
}

const FOLDERS: [Folder, IconName, string][] = [['inbox', 'inboxTray', 'Inbox'], ['drafts', 'file', 'Drafts'], ['outbox', 'logout', 'Outbox'], ['sent', 'mail', 'Sent'], ['archive', 'archive', 'Archive']];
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
