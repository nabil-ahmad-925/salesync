'use client';
import { useEffect, useState } from 'react';
import { del } from '@/lib/api/client';
import { errorMessage } from '@/lib/hooks';
import { Button, Modal } from './ui';
import { Icon, type IconName } from './icons';

/*
 * Help for a company that has just started:
 *  - SampleDataButton: a floating "Clear sample data" button on every screen while the company still has its example records.
 *    Only a company admin sees it (removing samples removes them for everyone). One click, one confirmation, and it is gone for good.
 *  - GuideToasts: short tips in the bottom-right corner, one at a time, for the screen you are on. Each is shown until you close it;
 *    "Hide tips" turns them all off, and the account menu's "Show tips again" brings them back. Kept per person in this browser.
 */

export interface SampleInfo { status: 'none' | 'pending' | 'seeding' | 'ready' | 'clearing' | 'cleared'; count: number; canClear: boolean }

export function SampleDataButton({ info }: { info: SampleInfo }) {
  const [confirm, setConfirm] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>();
  if (!info.canClear) return null;
  const clear = async () => {
    setBusy(true); setError(undefined);
    try { await del('/sample-data'); window.location.reload(); }
    catch (e) { setError(e); setBusy(false); }
  };
  return <>
    <button className="sample-fab" onClick={() => setConfirm(true)}><Icon name="trash" size={17} />Clear sample data</button>
    {confirm && <Modal title="Clear all sample data?" onClose={() => !busy && setConfirm(false)}>
      <p style={{ margin: '0 0 10px' }}>This removes the {info.count} example records marked <strong>[Sample]</strong> (deals, leads, contacts, organizations, activities, notes and projects) for everyone in your company.</p>
      <p className="muted" style={{ margin: '0 0 16px' }}>Anything you or your team added yourselves stays. This can&apos;t be undone.</p>
      {error ? <div className="err" role="alert" style={{ marginBottom: 12 }}>{errorMessage(error)}</div> : null}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <Button onClick={() => setConfirm(false)} disabled={busy}>Cancel</Button>
        <Button variant="danger" onClick={() => void clear()} busy={busy}>Clear sample data</Button>
      </div>
    </Modal>}
  </>;
}

interface Tip { id: string; icon: IconName; title: string; text: string; when: (path: string) => boolean }
const on = (prefix: string) => (path: string) => path.startsWith(prefix);
const crm = (path: string) => !path.startsWith('/companies') && !path.startsWith('/account');

function tipsFor(o: { platform: boolean; admin: boolean; sample: SampleInfo | null }): Tip[] {
  if (o.platform) return [
    { id: 'companies', icon: 'org', title: 'Your companies', text: 'Click New company to set one up. Its admin gets an email with a temporary password and invites their own team.', when: on('/companies') },
    { id: 'account', icon: 'lock', title: 'Keep this account safe', text: 'This account can create companies. Use a strong password, and sign out of devices you no longer use from My account.', when: on('/account') },
  ];
  const hasSamples = o.sample?.status === 'ready' || o.sample?.status === 'clearing';
  return [
    hasSamples
      ? { id: 'welcome-sample', icon: 'sparkle', title: 'Welcome to Salesync', text: 'Everything marked [Sample] is example data, so you can see how screens look with records in them. Click around: you can change or delete it freely.', when: crm }
      : { id: 'welcome', icon: 'sparkle', title: 'Welcome to Salesync', text: 'Use the menu on the left to move between screens, and the + button at the top to add a deal, lead, contact or activity.', when: crm },
    ...(hasSamples && o.admin ? [{ id: 'sample-clear', icon: 'trash' as IconName, title: 'Ready for your own data?', text: 'When you have finished exploring, click Clear sample data at the bottom left. It removes every [Sample] record for your whole team.', when: crm }] : []),
    ...(hasSamples && !o.admin ? [{ id: 'sample-member', icon: 'info' as IconName, title: 'About the [Sample] records', text: 'They are examples. Your company admin removes them all when your team is ready to start.', when: crm }] : []),
    ...(o.admin ? [{ id: 'invite', icon: 'team' as IconName, title: 'Invite your team', text: 'Go to Settings, then Team, to invite people. Choose each person\'s role there; they get an email with a temporary password.', when: crm }] : []),
    { id: 'deals', icon: 'deals', title: 'Your pipeline', text: 'Each column is a stage. Drag a deal to the next stage as it moves on, and open it to log calls, notes and emails.', when: on('/deals') },
    { id: 'leads', icon: 'leads', title: 'Leads', text: 'A lead is a possible deal you have not qualified yet. Open one and convert it to a deal when it is ready.', when: on('/leads') },
    { id: 'contacts', icon: 'contacts', title: 'People and companies', text: 'Contacts are people and Organizations are their companies. Switch between them in the panel on the left.', when: on('/contacts') },
    { id: 'calendar', icon: 'activities', title: 'Activities', text: 'Plan calls, meetings and tasks, and tick them off when they are done. Click one to edit it, or hover a cell to change just that field. In the calendar, drag an activity to move it.', when: on('/calendar') },
    { id: 'insights', icon: 'insights', title: 'Insights', text: 'Outreach, replies, meetings and deals over time. Change the dates or the channel at the top to filter.', when: on('/insights') },
    { id: 'inbox', icon: 'inbox', title: 'Sales Inbox', text: 'Connect your email account to read and answer customer emails here, linked to their deals and contacts.', when: on('/inbox') },
    { id: 'projects', icon: 'projects', title: 'Projects', text: 'Track delivery work after a deal is won. Drag a card between columns as it moves on, and open it for tasks.', when: on('/projects') },
    { id: 'canvas', icon: 'canvas', title: 'Canvas', text: 'A whiteboard for planning. Create a canvas, then add notes, shapes and links.', when: on('/canvas') },
    { id: 'settings', icon: 'settings', title: 'Settings', text: o.admin ? 'Invite people in Team, and set up pipelines, labels, channels and lists for your company.' : 'Set up the labels, lists and views you work with.', when: on('/settings') },
  ];
}

interface GuideState { off: boolean; seen: string[] }
const KEY = (userId: string) => `salesync.tips.${userId}`;
const load = (userId: string): GuideState => { try { return { off: false, seen: [], ...JSON.parse(localStorage.getItem(KEY(userId)) ?? '{}') }; } catch { return { off: false, seen: [] }; } };
const save = (userId: string, s: GuideState) => localStorage.setItem(KEY(userId), JSON.stringify(s));

/** For the account menu: brings back every tip. */
export function showTipsAgain(userId: string) { save(userId, { off: false, seen: [] }); window.dispatchEvent(new Event('salesync-tips')); }

export function GuideToasts({ userId, path, platform, admin, sample }: { userId: string; path: string; platform: boolean; admin: boolean; sample: SampleInfo | null }) {
  const [state, setState] = useState<GuideState | null>(null);
  useEffect(() => {
    const read = () => setState(load(userId));
    read(); window.addEventListener('salesync-tips', read);
    return () => window.removeEventListener('salesync-tips', read);
  }, [userId]);
  if (!state || state.off) return null;
  const waiting = tipsFor({ platform, admin, sample }).filter((t) => t.when(path) && !state.seen.includes(t.id));
  const tip = waiting[0];
  if (!tip) return null;
  const update = (s: GuideState) => { save(userId, s); setState(s); };
  return (
    <div className="guide-toast" role="status" aria-live="polite" key={tip.id}>
      <div className="guide-ico"><Icon name={tip.icon} size={20} /></div>
      <div className="guide-body">
        <div className="guide-title">{tip.title}</div>
        <p>{tip.text}</p>
        <div className="guide-actions">
          <button className="btn primary sm" onClick={() => update({ ...state, seen: [...state.seen, tip.id] })}>{waiting.length > 1 ? 'Next tip' : 'Got it'}</button>
          <button className="guide-hide" onClick={() => update({ ...state, off: true })}>Hide tips</button>
          {waiting.length > 1 && <span className="guide-count">{waiting.length - 1} more here</span>}
        </div>
      </div>
      <button className="guide-x" aria-label="Close tip" onClick={() => update({ ...state, seen: [...state.seen, tip.id] })}><Icon name="x" size={16} /></button>
    </div>
  );
}
