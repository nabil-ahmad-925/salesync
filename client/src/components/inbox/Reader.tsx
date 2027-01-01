'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, type Page } from '@/lib/api/client';
import { Button, ErrorBox, Loading, Spinner, dateTime, initials, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { ActivityModal } from '@/components/ActivityModal';
import { useNames } from '@/components/deals/names';
import { LINK_KINDS, plainText, who, type Addr } from './util';
import type { EmailDraft, EmailMessage, EmailThread } from '@shared/types/email';
import type { RecordLinks } from '@shared/types/primitives';

type Msg = EmailMessage & { bodyHtml: string };
type LinkKind = (typeof LINK_KINDS)[number];

function Body({ m }: { m: Msg }) {
  const [height, setHeight] = useState(120);
  // No scripts run in an email; same-origin is only there so the frame can be sized to its content.
  return <iframe title={`Message from ${m.from.email}`} className="mailbody" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" style={{ height }}
    srcDoc={`<base target="_blank"><style>body{font:14px/1.5 system-ui,sans-serif;margin:0;overflow-wrap:break-word}p{margin:0 0 8px}img{max-width:100%}</style>${m.bodyHtml || `<p>${m.snippet.replace(/</g, '&lt;')}</p>`}`}
    onLoad={(e) => { const h = e.currentTarget.contentDocument?.body.scrollHeight; if (h) setHeight(Math.min(Math.max(h + 34, 70), 900)); }} />;
}

function Attachments({ ids }: { ids: string[] }) {
  const [files, setFiles] = useState<{ id: string; name: string; url?: string }[]>();
  useEffect(() => { void Promise.all(ids.map((id) => get<{ url: string; name: string }>(`/files/${id}/download-url`).then((f) => ({ id, ...f })).catch(() => ({ id, name: 'Unavailable file', url: undefined })))).then(setFiles); }, [ids.join()]);
  if (!ids.length) return null;
  if (!files) return <div className="attach"><Loading small label="Loading attachments…" /></div>;
  return <div className="attach">{files.map((f) => f.url ? <a key={f.id} className="chip" href={f.url} target="_blank" rel="noopener noreferrer"><Icon name="file" size={13} /> {f.name}</a> : <span key={f.id} className="chip">{f.name}</span>)}</div>;
}

export function Reader({ id, accountId, own, shared, onBack, onPrev, onNext, onChanged, onCompose }: {
  id: string; accountId: string; own: string; shared: boolean; onBack: () => void; onPrev?: () => void; onNext?: () => void; onChanged: () => void; onCompose: (d: Partial<EmailDraft>) => void;
}) {
  const { can } = useMe(); const a = useAction();
  const [data, setData] = useState<{ thread: EmailThread; messages: Msg[] }>(); const [error, setError] = useState<unknown>(); const [openIds, setOpenIds] = useState<Set<string>>(new Set()); const [schedule, setSchedule] = useState(false);
  const current = useRef(id); current.current = id; const [doing, setDoing] = useState('');
  const reload = useCallback(async () => { try { const r = await get<{ thread: EmailThread; messages: Msg[] }>(`/inbox/threads/${id}`); if (current.current !== id) return; setData(r); setOpenIds((o) => (o.size ? o : new Set(r.messages.slice(-1).map((m) => m.id)))); setError(undefined); return r; } catch (e) { if (current.current === id) setError(e); } }, [id]);
  useEffect(() => { setData(undefined); setOpenIds(new Set()); void reload().then((r) => { if (r) onChanged(); }); }, [reload]);
  if (!data) return error ? <><Button small onClick={onBack}>Back</Button><ErrorBox error={error} /></> : <Loading />;
  const { thread, messages } = data; const last = messages.at(-1);
  const mine = (x: Addr) => x.email.toLowerCase() === own.toLowerCase();
  const re = /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`;
  const replyTo = !last ? [] : last.direction === 'inbound' ? [last.from] : last.to;
  const others = !last ? [] : [...replyTo, ...(last.direction === 'inbound' ? last.to : [])].filter((x, i, all) => !mine(x) && all.findIndex((y) => y.email.toLowerCase() === x.email.toLowerCase()) === i);
  const copy = (last?.cc ?? []).filter((x) => !mine(x) && !others.some((o) => o.email.toLowerCase() === x.email.toLowerCase()));
  const reply = (to: Addr[], cc: Addr[] = []) => onCompose({ accountId, to: to.map((x) => x.email), cc: cc.map((x) => x.email), subject: re, bodyHtml: '', links: thread.links });
  const forward = () => last && onCompose({ accountId, to: [], subject: /^fwd:/i.test(thread.subject) ? thread.subject : `Fwd: ${thread.subject}`, links: thread.links,
    bodyHtml: ['', '', '---------- Forwarded message ----------', `From: ${who(last.from)} <${last.from.email}>`, `Date: ${dateTime(last.sentAt)}`, `Subject: ${last.subject}`, '', plainText(last.bodyHtml || last.snippet)].map((l) => `<p>${l ? l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>') : '<br>'}</p>`).join('') });
  const setLinks = (links: RecordLinks) => { setDoing('links'); return a.run(async () => { await post(`/inbox/threads/${id}/link`, { links }); await reload(); onChanged(); }); };
  const toggle = (mid: string) => setOpenIds((o) => { const n = new Set(o); if (n.has(mid)) n.delete(mid); else n.add(mid); return n; });
  return (
    <>
      <div className="bar readbar">
        <button className="btn" onClick={onBack}><Icon name="chevronRight" size={15} style={{ transform: 'rotate(180deg)' }} /> Back</button>
        <Button busy={a.busy && doing === 'archive'} disabled={a.busy} onClick={() => { setDoing('archive'); void a.run(async () => { await post(`/inbox/threads/${id}/archive`, { archive: thread.folder === 'inbox' }); onChanged(); onBack(); }); }}><Icon name="archive" size={15} /> {thread.folder === 'inbox' ? 'Archive' : 'Move to inbox'}</Button>
        {can('activities:create') && <Button onClick={() => setSchedule(true)}><Icon name="activities" size={15} /> Schedule activity</Button>}
        <div className="grow" />
        <button className="btn icon" aria-label="Newer conversation" disabled={!onPrev} onClick={onPrev}><Icon name="arrowUp" size={15} /></button>
        <button className="btn icon" aria-label="Older conversation" disabled={!onNext} onClick={onNext}><Icon name="arrowDown" size={15} /></button>
      </div>
      <ErrorBox error={error ?? a.error} />
      <div className="reader">
        <div>
          <h2 className="subject">{thread.subject || '(no subject)'}</h2>
          {messages.map((m) => { const open = openIds.has(m.id); return (
            <article key={m.id} className="msg">
              <button className="msghead" aria-expanded={open} onClick={() => toggle(m.id)}>
                <span className="avatar" aria-hidden="true">{initials(who(m.from))}</span>
                <span className="grow"><span><b>{mine(m.from) ? 'Me' : who(m.from)}</b> <span className="muted">{m.from.email}</span></span>
                  <span className="muted one">{open ? `To ${m.to.map(who).join(', ')}${m.cc.length ? ` · Cc ${m.cc.map(who).join(', ')}` : ''}` : m.snippet}</span></span>
                <span className="muted">{dateTime(m.sentAt)}</span>
              </button>
              {open && <><Body m={m} /><Attachments ids={m.attachmentFileIds} /></>}
            </article>); })}
          {last && <div className="replybar">
            <Button variant="primary" onClick={() => reply(replyTo)}>Reply</Button>
            {others.length + copy.length > 1 && <Button onClick={() => reply(others, copy)}>Reply all</Button>}
            <Button onClick={forward}>Forward</Button>
          </div>}
        </div>
        <LinkPanel thread={thread} messages={messages} own={own} shared={shared} busy={a.busy} setLinks={setLinks} />
      </div>
      {schedule && <ActivityModal defaults={{ type: 'email', contactId: thread.links.contactIds[0] ?? null, organizationId: thread.links.organizationIds[0] ?? null, dealId: thread.links.dealIds[0] ?? null, leadId: thread.links.dealIds[0] ? null : thread.links.leadIds[0] ?? null }}
        onClose={() => setSchedule(false)} onSaved={() => setSchedule(false)} />}
    </>
  );
}

function LinkPanel({ thread, messages, own, shared, busy, setLinks }: { thread: EmailThread; messages: Msg[]; own: string; shared: boolean; busy: boolean; setLinks: (l: RecordLinks) => void }) {
  const { can } = useMe(); const a = useAction(); const [adding, setAdding] = useState<LinkKind>(); const [q, setQ] = useState(''); const [found, setFound] = useState<{ id: string; name?: string; title?: string }[]>([]); const [looking, setLooking] = useState(false); const [failed, setFailed] = useState(false); const [person, setPerson] = useState('');
  const [known, setKnown] = useState<Set<string>>();
  const links = thread.links;
  const names = { contacts: useNames('contacts', links.contactIds), organizations: useNames('organizations', links.organizationIds), deals: useNames('deals', links.dealIds), leads: useNames('leads', links.leadIds) };
  useEffect(() => {
    if (!adding || q.trim().length < 2) { setFound([]); setLooking(false); return; }
    let live = true; setLooking(true); setFailed(false);
    const t = setTimeout(() => get<Page<{ id: string; name?: string; title?: string }>>(`/${adding.kind}`, { q: q.trim(), limit: 8 }).then((r) => { if (live) setFound(r.items); }).catch(() => { if (live) { setFound([]); setFailed(true); } }).finally(() => { if (live) setLooking(false); }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, adding]);

  const senders = messages.map((m) => m.from).filter((x, i, all) => x.email.toLowerCase() !== own.toLowerCase() && all.findIndex((y) => y.email.toLowerCase() === x.email.toLowerCase()) === i);
  useEffect(() => {
    if (!can('contacts:create')) return;
    void Promise.all(links.contactIds.map((id) => get<{ emails: { value: string }[] }>(`/contacts/${id}`).then((c) => c.emails.map((e) => e.value.toLowerCase())).catch(() => []))).then((all) => setKnown(new Set(all.flat())));
  }, [links.contactIds.join()]);
  const unknown = known ? senders.filter((s) => !known.has(s.email.toLowerCase())) : [];
  const addPerson = (s: Addr) => a.run(async () => {
    const [first, ...rest] = (s.name || s.email.split('@')[0]!).trim().split(/\s+/);
    const c = await post<{ id: string }>('/contacts', { firstName: first, lastName: rest.join(' '), emails: [{ value: s.email, label: 'work', primary: true }] });
    setLinks({ ...links, contactIds: [...links.contactIds, c.id] });
  });

  return (
    <aside className="linkpanel" aria-label="Linked records">
      <h3>Linked to{busy && <Spinner size={14} />}</h3>
      {LINK_KINDS.map((k) => links[k.key].map((rid) => <div key={rid} className="linked">
        <Icon name={k.icon} size={15} /><a href={`/${k.kind}/${rid}/`}>{names[k.kind][rid] || k.label}</a>
        <button className="tbtn" aria-label={`Unlink ${names[k.kind][rid] || k.label}`} disabled={busy} onClick={() => setLinks({ ...links, [k.key]: links[k.key].filter((x) => x !== rid) })}><Icon name="x" size={12} /></button></div>))}
      {LINK_KINDS.every((k) => links[k.key].length === 0) && <p className="muted">Not linked to anything yet.</p>}
      {adding ? <div className="linkadd">
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${adding.label.toLowerCase()} (2+ letters)`} aria-label={`Search ${adding.label}`} />
        {found.filter((r) => !links[adding.key].includes(r.id)).map((r) => <button key={r.id} className="linkish" disabled={busy} onClick={() => { setLinks({ ...links, [adding.key]: [...links[adding.key], r.id] }); setAdding(undefined); setQ(''); }}>{r.name ?? r.title}</button>)}
        {looking && <Loading small label="Searching…" />}
        {!looking && q.trim().length >= 2 && found.length === 0 && <span className="muted">{failed ? 'The search did not work. Try again.' : 'No matches'}</span>}
        <button className="tbtn" onClick={() => { setAdding(undefined); setQ(''); }}>Cancel</button>
      </div> : <div className="linkbtns">{LINK_KINDS.filter((k) => can(`${k.kind}:read`)).map((k) => <button key={k.key} className="btn" onClick={() => setAdding(k)}><Icon name="plus" size={13} /> {k.label}</button>)}</div>}
      <ErrorBox error={a.error} />
      {unknown.length > 0 && <><h3>Not in your contacts</h3>{unknown.map((s) => <div key={s.email} className="linked"><span className="grow">{who(s)}<div className="muted">{s.email}</div></span><Button small busy={a.busy && person === s.email} disabled={a.busy || busy} onClick={() => { setPerson(s.email); void addPerson(s); }}>Add person</Button></div>)}</>}
      <p className="muted note"><Icon name="lock" size={13} /> {shared ? 'Teammates who can see a linked record can read this conversation.' : 'This mailbox is private: only you can read this, even when it is linked.'}</p>
    </aside>
  );
}
