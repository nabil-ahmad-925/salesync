'use client';
import { ask } from '@/lib/feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, post, type Page } from '@/lib/api/client';
import { IconAction, Button, Empty, ErrorBox, SkeletonRows, Spinner, dateTime, initials, useAction } from '@/components/ui';
import { SubItem, SubLayout } from '@/components/AppShell';
import { Icon, type IconName } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { SyncStep } from '@/components/ConnectEmail';
import { useNames } from '@/components/deals/names';
import type { EmailAcct } from '@/components/Accounts';
import { Compose, Templates } from './Compose';
import { Reader } from './Reader';
import { LINK_KINDS, linkCount, shortWhen, who } from './util';
import type { EmailDraft, EmailMessage, EmailThread } from '@shared/types/email';

export type Folder = 'inbox' | 'drafts' | 'outbox' | 'sent' | 'archive';
export const FOLDERS: [Folder, IconName, string][] = [['inbox', 'inboxTray', 'Inbox'], ['drafts', 'file', 'Drafts'], ['outbox', 'logout', 'Outbox'], ['sent', 'mail', 'Sent'], ['archive', 'archive', 'Archive']];
type Show = 'all' | 'unread' | 'linked' | 'unlinked';
interface Row { key: string; threadId: string; people: string; subject: string; snippet: string; at: string; unread: boolean; count: number; links?: EmailThread['links'] }

export function Mailbox({ accounts, reload }: { accounts: EmailAcct[]; reload: () => Promise<void> }) {
  const [accountId, setAccountId] = useState(accounts.find((x) => !x.setupPending)?.id ?? accounts[0]!.id);
  const account = accounts.find((x) => x.id === accountId) ?? accounts[0]!;
  const [folder, setFolder] = useState<Folder>('inbox'); const [rows, setRows] = useState<Row[]>(); const [cursor, setCursor] = useState<string>();
  // The start of each page visited, for the way back. It belongs to one folder of one mailbox.
  const [size, setSize] = useState(25); const spot = `${accountId}/${folder}/${size}`; const [trail, setTrail] = useState<{ spot: string; starts: { cursor?: string; from: number }[] }>({ spot: '', starts: [] });
  const starts = trail.spot === spot ? trail.starts : [{ from: 1 }]; const here = starts.at(-1)!;
  const [drafts, setDrafts] = useState<EmailDraft[]>([]); const [outbox, setOutbox] = useState<EmailDraft[]>([]); const [unread, setUnread] = useState(0);
  const [q, setQ] = useState(''); const [show, setShow] = useState<Show>('all'); const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null); const [compose, setCompose] = useState<Partial<EmailDraft> | null>(null); const [templates, setTemplates] = useState(false); const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<unknown>(); const [notice, setNotice] = useState<string>(); const a = useAction();
  // Only the latest request may fill the list, so a slow one for another folder cannot overwrite it.
  const latest = useRef(0);

  const own = account.address.toLowerCase();
  const toRow = (t: EmailThread): Row => ({ key: t.id, threadId: t.id, people: t.participants.filter((p) => p.email.toLowerCase() !== own).map(who).join(', ') || 'Me', subject: t.subject, snippet: t.snippet, at: t.lastMessageAt, unread: t.isUnread, count: t.messageCount, links: t.links });
  const sentRow = (m: EmailMessage): Row => ({ key: m.id, threadId: m.threadId, people: `To: ${m.to.map(who).join(', ')}`, subject: m.subject, snippet: m.snippet, at: m.sentAt, unread: false, count: 1 });
  const page = async (f: Folder, after?: string) => {
    const r = await get<Page<EmailThread | EmailMessage>>('/inbox/threads', { folder: f, accountId, limit: size, cursor: after });
    return { rows: f === 'sent' ? (r.items as EmailMessage[]).map(sentRow) : (r.items as EmailThread[]).map(toRow), cursor: r.nextCursor };
  };

  const [loading, setLoading] = useState(true);
  const load = useCallback(async (quiet = false) => {
    const run = ++latest.current; if (!quiet) setLoading(true);
    try {
      const listed = folder === 'inbox' || folder === 'sent' || folder === 'archive';
      const [d, o, list, inbox] = await Promise.all([
        get<Page<EmailDraft>>('/inbox/drafts'), get<Page<EmailDraft>>('/inbox/drafts', { box: 'outbox' }),
        listed ? page(folder, here.cursor) : undefined,
        folder === 'inbox' && !here.cursor ? undefined : page('inbox'),
      ]);
      if (run !== latest.current) return;
      setDrafts(d.items.filter((x) => x.accountId === accountId)); setOutbox(o.items.filter((x) => x.accountId === accountId));
      setUnread(((inbox ?? list)?.rows ?? []).filter((x) => x.unread).length);
      setRows(list?.rows ?? []); setCursor(list?.cursor); setError(undefined);
    } catch (e) { if (run === latest.current) { setError(e); setRows((x) => x ?? []); } } finally { if (run === latest.current) setLoading(false); }
  }, [accountId, folder, size, here.cursor]);
  useEffect(() => { setRows(undefined); setCursor(undefined); setSel(new Set()); void load(); }, [load]);
  useEffect(() => { if (open || sel.size) return; const t = setInterval(() => { if (!document.hidden) { void load(true); void reload(); } }, 60_000); return () => clearInterval(t); }, [load, open, sel.size]);
  useEffect(() => { const t = new URLSearchParams(window.location.search).get('thread'); if (t) setOpen(t); }, []);

  const go = (f: Folder) => { setFolder(f); setOpen(null); setQ(''); setShow('all'); setNotice(undefined); };
  const needle = q.trim().toLowerCase();
  const threaded = folder === 'inbox' || folder === 'archive';
  const shown = (rows ?? []).filter((r) => (!needle || `${r.people} ${r.subject} ${r.snippet}`.toLowerCase().includes(needle))
    && (!threaded || show === 'all' || (show === 'unread' ? r.unread : show === 'linked' ? linkCount(r.links) > 0 : linkCount(r.links) === 0)));
  const names = {
    contacts: useNames('contacts', (rows ?? []).flatMap((r) => r.links?.contactIds ?? [])), organizations: useNames('organizations', (rows ?? []).flatMap((r) => r.links?.organizationIds ?? [])),
    deals: useNames('deals', (rows ?? []).flatMap((r) => r.links?.dealIds ?? [])), leads: useNames('leads', (rows ?? []).flatMap((r) => r.links?.leadIds ?? [])),
  };
  const chips = (r: Row) => [LINK_KINDS[2], LINK_KINDS[3], LINK_KINDS[0], LINK_KINDS[1]].flatMap((k) => (r.links?.[k.key] ?? []).map((id) => ({ id, icon: k.icon, label: names[k.kind][id] || k.label })));
  const [doing, setDoing] = useState<string | null>(null);
  const act = (key: string, fn: () => Promise<unknown>) => { setDoing(key); return a.run(fn).finally(() => setDoing(null)); };
  const archive = (ids: string[], key = 'bulk') => act(key, async () => { try { for (const id of ids) await post(`/inbox/threads/${id}/archive`, { archive: folder === 'inbox' }); } finally { setSel(new Set()); await load(); } });
  const at = shown.findIndex((r) => r.threadId === open);
  const pending = folder === 'drafts' ? drafts : outbox;
  const count: Partial<Record<Folder, number>> = { inbox: unread, drafts: drafts.length, outbox: outbox.length };
  const synced = account.lastSyncAt ? `Synced ${shortWhen(account.lastSyncAt)}` : 'Not synced yet';

  return (
    <SubLayout nav={<>
      <Button variant="primary" disabled={account.setupPending} onClick={() => setCompose({ accountId, to: [], subject: '', bodyHtml: '' })}><Icon name="plus" size={16} /> New email</Button>
      {FOLDERS.map(([f, ic, l]) => <SubItem key={f} icon={ic} on={folder === f} onClick={() => go(f)}>{l}{!!count[f] && <span className="navcount">{count[f]}</span>}</SubItem>)}
      <div className="grp">Manage</div>
      <SubItem icon="note" onClick={() => setTemplates(true)}>Templates</SubItem>
      <SubItem icon="settings" href="/settings/">Mailboxes</SubItem>
    </>}>
      {notice && <div className="notice" role="status"><Icon name="check" size={17} /><span>{notice}</span><button className="linkish" onClick={() => setNotice(undefined)}>Dismiss</button></div>}
      {account.status !== 'connected' && <div className="err">This mailbox needs to be reconnected: {account.statusMessage ?? 'sync failed'}. <a href="/settings/">Open Mailboxes</a></div>}
      {account.setupPending && <div className="banner"><Icon name="mail" size={22} /><div className="grow"><b>{account.address} is connected.</b><div>Choose what to sync to start seeing its email.</div></div><Button variant="primary" onClick={() => setSyncing(true)}>Start sync</Button></div>}
      {syncing && <SyncStep accountId={account.id} onBack={() => setSyncing(false)} onClose={() => setSyncing(false)} onStarted={() => { setSyncing(false); void reload().then(() => load()); }} />}
      <ErrorBox error={error ?? a.error} />

      {open ? <Reader id={open} accountId={accountId} own={account.address} shared={account.isShared || account.visibility === 'shared'} onBack={() => setOpen(null)}
        onPrev={at > 0 ? () => setOpen(shown[at - 1]!.threadId) : undefined} onNext={at >= 0 && at < shown.length - 1 ? () => setOpen(shown[at + 1]!.threadId) : undefined}
        onChanged={() => void load()} onCompose={setCompose} /> : <>
        <div className="bar">
          <input type="search" className="mailsearch" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the emails listed here" aria-label="Search emails" disabled={!threaded && folder !== 'sent'} />
          {threaded && <div className="seg textseg" role="group" aria-label="Show">{([['all', 'All'], ['unread', 'Unread'], ['linked', 'Linked'], ['unlinked', 'Not linked']] as [Show, string][]).map(([v, l]) => <button key={v} className={show === v ? 'on' : ''} aria-pressed={show === v} onClick={() => setShow(v)}>{l}</button>)}</div>}
          <div className="grow" />
          {accounts.length > 1 ? <select value={accountId} onChange={(e) => { setAccountId(e.target.value); setOpen(null); }} aria-label="Mailbox">{accounts.map((x) => <option key={x.id} value={x.id}>{x.address}{x.isShared ? ' (shared)' : ''}</option>)}</select> : <span className="muted">{account.address}</span>}
          <span className="muted">{synced}</span>
          <button className="btn icon" aria-label="Refresh" title="Refresh" disabled={loading} onClick={() => void reload().then(() => load())}>{loading && rows ? <Spinner size={16} /> : <Icon name="refresh" size={16} />}</button>
        </div>
        {sel.size > 0 && <div className="bar bulk"><b>{sel.size} selected</b><div className="grow" /><Button small busy={doing === 'bulk'} disabled={a.busy} onClick={() => archive([...sel])}>{folder === 'inbox' ? 'Archive' : 'Move to inbox'}</Button></div>}

        <div className={`updating ${loading && rows ? 'on' : ''}`} aria-busy={loading}>{!rows ? <SkeletonRows rows={8} height={18} /> : folder === 'drafts' || folder === 'outbox' ? (pending.length === 0 ? <Empty>{folder === 'outbox' ? 'Nothing waiting to be sent.' : 'No drafts.'}</Empty> : <div className="maillist">
          {pending.map((d) => <div key={d.id} className="mailrow plain">
            <span className="from">{d.to.join(', ') || '(no recipient)'}</span>
            <span className="text"><b>{d.subject || '(no subject)'}</b>{d.error && <span className="late"> {d.error}</span>}</span>
            <span className={`chip ${d.status === 'failed' ? 'late' : ''}`}>{d.status === 'queued' && d.scheduledAt ? `Scheduled ${dateTime(d.scheduledAt)}` : d.status === 'queued' ? 'Waiting to send' : d.status === 'sending' ? 'Sending' : d.status === 'failed' ? 'Failed' : `Saved ${shortWhen(d.updatedAt)}`}</span>
            <span className="rowacts">
              {(d.status === 'draft' || d.status === 'failed') && <IconAction icon="pencil" label="Edit draft" onClick={() => setCompose(d)} />}
              {d.status === 'failed' && <Button small busy={doing === `send${d.id}`} disabled={a.busy} onClick={() => act(`send${d.id}`, async () => { await post(`/inbox/drafts/${d.id}/send`); await load(); })}>Retry</Button>}
              {d.status !== 'sending' && <IconAction danger icon={d.status === 'queued' ? 'x' : 'trash'} label={d.status === 'queued' ? 'Cancel sending' : 'Delete draft'} busy={doing === `del${d.id}`} disabled={a.busy} onClick={async () => { if (await ask(d.status === 'queued' ? 'Cancel this email? It will not be sent.' : 'Delete this draft?')) void act(`del${d.id}`, async () => { await del(`/inbox/drafts/${d.id}`); await load(); }); }} />}
            </span></div>)}
        </div>) : shown.length === 0 ? <Empty>{needle || show !== 'all' ? 'No emails match.' : folder === 'inbox' ? 'Your inbox is empty. New mail appears here within a couple of minutes.' : 'No messages here.'}</Empty> : <div className="maillist">
          {shown.map((r) => { const c = chips(r); return (
            <div key={r.key} className={`mailrow ${r.unread ? 'unread' : ''} ${sel.has(r.threadId) ? 'sel' : ''}`}>
              {threaded ? <input type="checkbox" aria-label={`Select ${r.subject}`} checked={sel.has(r.threadId)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(r.threadId)) n.delete(r.threadId); else n.add(r.threadId); return n; })} /> : <span />}
              <button className="open" onClick={() => setOpen(r.threadId)}>
                <span className="avatar" aria-hidden="true">{initials(r.people.replace(/^To: /, ''))}</span>
                <span className="from">{r.people}{r.count > 1 && <span className="muted"> {r.count}</span>}</span>
                <span className="text"><b>{r.subject || '(no subject)'}</b> <span className="muted">– {r.snippet}</span></span>
                <span className="tags">{c.slice(0, 2).map((x) => <span key={x.id} className="chip" title={x.label}><Icon name={x.icon} size={12} /> {x.label}</span>)}{c.length > 2 && <span className="chip">+{c.length - 2}</span>}</span>
                <span className="when">{shortWhen(r.at)}</span>
              </button>
              {threaded && <button className="tbtn quick" aria-label={`${folder === 'inbox' ? 'Archive' : 'Move to inbox'} ${r.subject}`} title={folder === 'inbox' ? 'Archive' : 'Move to inbox'} disabled={a.busy} onClick={() => archive([r.threadId], r.threadId)}>{doing === r.threadId ? <Spinner size={15} /> : <Icon name="archive" size={16} />}</button>}
            </div>); })}
        </div>}</div>
        {rows && folder !== 'drafts' && folder !== 'outbox' && <Pager from={rows.length ? here.from : 0} to={here.from + rows.length - 1} page={starts.length - 1} size={size} loading={loading} setSize={setSize}
          next={cursor && rows.length ? () => { setTrail({ spot, starts: [...starts, { cursor, from: here.from + rows.length }] }); window.scrollTo({ top: 0 }); } : undefined} prev={starts.length > 1 ? () => { setTrail({ spot, starts: starts.slice(0, -1) }); window.scrollTo({ top: 0 }); } : undefined} />}
      </>}

      {compose && <Compose draft={compose} onClose={() => { setCompose(null); void load(); }} onDone={(m) => { setCompose(null); setNotice(m); void load(); }} />}
      {templates && <Templates onClose={() => setTemplates(false)} />}
    </SubLayout>
  );
}
