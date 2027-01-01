'use client';
import { useEffect, useState } from 'react';
import { del } from '@/lib/api/client';
import { errorMessage } from '@/lib/hooks';
import { go } from '@/lib/nav';
import { Button, Modal } from './ui';
import { Icon, type IconName } from './icons';
import { GuideScene, type Scene } from './GuideScenes';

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
    <button className="sample-fab" title="Clear sample data" onClick={() => setConfirm(true)}><Icon name="trash" size={17} /><span className="l">Clear sample data</span></button>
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

interface Tip { id: string; scene: Scene; title: string; text: string; find?: [selector: string, text?: string]; link?: [label: string, href: string] }
interface Guide { name: string; icon: IconName; tips: Tip[] }
const MAIN = '.main .btn.primary';

function welcome(o: { admin: boolean; sample: SampleInfo | null }): Guide {
  const samples = o.sample?.status === 'ready' || o.sample?.status === 'clearing';
  return { name: 'Getting started', icon: 'sparkle', tips: [
    { id: 'g-flow', scene: 'flow', title: 'From first contact to finished work', text: 'A lead becomes a deal, a won deal becomes a project, and every call, email and note stays with it.', find: ['.topbar [aria-label="Add new"], [aria-label="Add new"]'] },
    ...(samples ? [{ id: 'g-sample', scene: 'sample' as const, title: 'Practise on the [Sample] records', text: o.admin ? 'Move them, edit them, close them. When you are ready for real data, one button removes them for your whole team.' : 'Move them, edit them, close them. Your company admin removes them when the team is ready for real data.', find: ['.sample-fab'] as [string] }] : []),
    ...(o.admin ? [{ id: 'g-team', scene: 'team' as const, title: 'Bring in your sales team', text: 'Invite people by email and give each one a role, so they see only what their job needs.', link: ['Invite people', '/settings/?tab=team'] as [string, string] }] : []),
  ] };
}

const PAGES: Record<string, Omit<Guide, 'tips'> & { tips: (admin: boolean) => Tip[] }> = {
  deals: { name: 'Deals', icon: 'deals', tips: (admin) => [
    { id: 'g-deals-move', scene: 'pipeline', title: 'Drag a deal to move it forward', text: 'Each column is a stage of your pipeline. Every move is kept in the deal\'s history, with the stage names.', find: [MAIN, 'Deal'] },
    { id: 'g-deals-closed', scene: 'forecast', title: 'See what you won, and why you lost', text: 'The Won and Lost tabs list closed deals with their dates and lost reasons. The $ view forecasts what is still open.', find: ['.main [role=tab]', 'Won'] },
    ...(admin ? [{ id: 'g-deals-stages', scene: 'edit' as const, title: 'Make the stages your own', text: 'Rename, add and reorder stages so the board matches how your team really sells.', find: ['.main [aria-label="Edit pipeline"]'] as [string] }] : []),
  ] },
  leads: { name: 'Leads', icon: 'leads', tips: () => [
    { id: 'g-leads-convert', scene: 'lead', title: 'Qualify first, then convert', text: 'Keep unproven interest here. When a lead is real, open it and choose Convert to deal.', find: [MAIN, 'Lead'] },
    { id: 'g-leads-archive', scene: 'sample', title: 'Clear out leads that went quiet', text: 'Archived leads leave your inbox but are not lost. The archive also shows which leads became deals.', find: ['.main [aria-label="Archive"]'] },
  ] },
  contacts: { name: 'Contacts', icon: 'contacts', tips: () => [
    { id: 'g-contacts-link', scene: 'people', title: 'People, linked to their organization', text: 'Open anyone to see their organization, deals, emails and activities in one place.', find: [MAIN, 'Person'] },
    { id: 'g-contacts-import', scene: 'import', title: 'Bring your list from a CSV file', text: 'In People, open the arrow beside the green button. You see a preview before anything is imported.', find: ['.main [aria-label="More add options"]'] },
    { id: 'g-contacts-merge', scene: 'people', title: 'One person, one record', text: 'Merge duplicates finds people entered twice and joins them, with their deals and history.', find: ['.item', 'Merge duplicates'] },
  ] },
  calendar: { name: 'Activities', icon: 'activities', tips: () => [
    { id: 'g-acts-next', scene: 'tick', title: 'Always know the next step', text: 'Plan a call, meeting or task for every open deal, and tick it off here when it is done. Overdue ones show in red.', find: [MAIN, 'Activity'] },
    { id: 'g-acts-calendar', scene: 'calendar', title: 'Plans changed? Drag it', text: 'In the calendar view, drag an activity to another day or time.', find: ['.main [aria-label="Calendar view"]'] },
    { id: 'g-acts-scheduler', scene: 'calendar', title: 'Let customers pick a time', text: 'Meeting scheduler gives you a booking link that offers only the times you are free.', find: ['.main .btn', 'Meeting scheduler'] },
  ] },
  insights: { name: 'Insights', icon: 'insights', tips: () => [
    { id: 'g-insights-range', scene: 'bars', title: 'See what your outreach brings in', text: 'Follow outreach, replies, meetings and deals over time. Switch between 7, 30 and 90 days to spot a trend.', find: ['.main .btn', '30 days'] },
    { id: 'g-insights-channels', scene: 'bars', title: 'Compare your channels', text: 'Channels shows which ones earn replies, so you know where the next hour is best spent.', find: ['.item', 'Channels'] },
  ] },
  inbox: { name: 'Sales Inbox', icon: 'inbox', tips: () => [
    { id: 'g-inbox-link', scene: 'mail', title: 'Customer email, next to the deal', text: 'Connect your Gmail or Microsoft mailbox. Conversations then appear on the contact and deal they belong to.', find: [MAIN, 'Get started'] },
    { id: 'g-inbox-send', scene: 'mail', title: 'Write now, send later', text: 'Start from a template, pick a time, and follow it in Outbox until it goes out.', find: [MAIN, 'New email'] },
  ] },
  projects: { name: 'Projects', icon: 'projects', tips: () => [
    { id: 'g-projects-deliver', scene: 'project', title: 'Deliver what you sold', text: 'Open a project for its tasks, checklist, files and links. Its details save as you type.', find: [MAIN, 'Project'] },
    { id: 'g-projects-done', scene: 'tick', title: 'Complete means complete', text: 'A project can be marked as completed only when none of its tasks is pending. Tasks lists them all in one place.', find: ['.item', 'Tasks'] },
  ] },
  canvas: { name: 'Canvas', icon: 'canvas', tips: () => [
    { id: 'g-canvas-map', scene: 'nodes', title: 'Map the account before you call', text: 'Put notes, links and files on a board and draw lines between them. It saves by itself.', find: [MAIN, 'Canvas'] },
    { id: 'g-canvas-folders', scene: 'settings', title: 'Keep boards easy to find', text: 'Group canvases in folders, and add tags to filter them later.', find: ['.main .btn', 'Folder'] },
  ] },
  settings: { name: 'Settings', icon: 'settings', tips: (admin) => admin ? [
    { id: 'g-set-team', scene: 'team', title: 'Roles decide who sees what', text: 'Use the built-in roles, or create your own and choose what it can open and change.', find: ['.main [role=tab], .main .tabs button', 'Roles'] },
    { id: 'g-set-lists', scene: 'settings', title: 'Speak your team\'s language', text: 'Set up the pipelines, channels and labels people pick from across Salesync.', find: ['.main [role=tab], .main .tabs button', 'Pipelines'] },
  ] : [{ id: 'g-set-own', scene: 'settings', title: 'Connect your own accounts', text: 'Link your mailbox and calendar so your emails and meetings show up next to your deals.', find: ['.main [role=tab], .main .tabs button', 'Integrations'] }] },
};
const PLATFORM: Record<string, Guide> = {
  companies: { name: 'Companies', icon: 'org', tips: [{ id: 'g-companies', scene: 'team', title: 'Set up a new company', text: 'Name it and enter its admin\'s email. They get a temporary password and invite their own team.', find: [MAIN, 'New company'] }] },
  account: { name: 'My account', icon: 'lock', tips: [{ id: 'g-account', scene: 'lock', title: 'Keep this account safe', text: 'It can create companies. Use a strong password, and sign out everywhere if a device is lost.', find: ['.main .btn', 'Sign out everywhere'] }] },
};

function guideFor(path: string, seen: string[], o: { platform: boolean; admin: boolean; sample: SampleInfo | null }): Guide | null {
  const page = path.split('/')[1] ?? '';
  if (o.platform) return PLATFORM[page] ?? null;
  if (page === 'companies' || page === 'account') return null;
  const first = welcome(o);
  if (first.tips.some((t) => !seen.includes(t.id))) return first;
  const g = PAGES[page]; return g ? { ...g, tips: g.tips(o.admin) } : null;
}

function findOnPage([selector, text]: NonNullable<Tip['find']>): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(selector)].find((e) => e.offsetParent !== null || getComputedStyle(e).position === 'fixed' ? !text || e.innerText.trim() === text : false);
}
function pointAt(el: HTMLElement) {
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  const ring = document.createElement('div'); ring.className = 'guide-ring'; document.body.append(ring);
  const place = () => { const r = el.getBoundingClientRect(); Object.assign(ring.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` }); };
  place(); const follow = setInterval(place, 50);
  const end = () => { clearInterval(follow); clearTimeout(timer); ring.remove(); document.removeEventListener('pointerdown', end); };
  const timer = setTimeout(end, 4500); document.addEventListener('pointerdown', end);
}

interface GuideState { off: boolean; seen: string[] }
const KEY = (userId: string) => `salesync.tips.${userId}`;
const load = (userId: string): GuideState => { try { return { off: false, seen: [], ...JSON.parse(localStorage.getItem(KEY(userId)) ?? '{}') }; } catch { return { off: false, seen: [] }; } };
const save = (userId: string, s: GuideState) => localStorage.setItem(KEY(userId), JSON.stringify(s));

export function showTipsAgain(userId: string) { save(userId, { off: false, seen: [] }); window.dispatchEvent(new Event('salesync-tips')); }

export function GuideToasts({ userId, path, platform, admin, sample }: { userId: string; path: string; platform: boolean; admin: boolean; sample: SampleInfo | null }) {
  const [state, setState] = useState<GuideState | null>(null); const [open, setOpen] = useState(true);
  const [at, setAt] = useState<number | null>(null); const [target, setTarget] = useState(false); const [using, setUsing] = useState(false);
  const page = path.split('/')[1];
  useEffect(() => {
    const read = () => setState(load(userId)); const again = () => { read(); setAt(null); setOpen(true); };
    read(); window.addEventListener('salesync-tips', again);
    return () => window.removeEventListener('salesync-tips', again);
  }, [userId]);
  useEffect(() => { setAt(null); setUsing(false); setOpen(!window.matchMedia('(max-width:760px)').matches); }, [page]);
  useEffect(() => { if (!open || using || window.matchMedia('(max-width:760px)').matches) return; const t = setTimeout(() => setOpen(false), 15000); return () => clearTimeout(t); }, [open, using, page]);

  const guide = state && !state.off ? guideFor(path, state.seen, { platform, admin, sample }) : null;
  const firstNew = guide ? guide.tips.findIndex((t) => !state!.seen.includes(t.id)) : -1;
  const tip = guide && firstNew >= 0 ? guide.tips[Math.min(at ?? firstNew, guide.tips.length - 1)] : undefined;
  useEffect(() => {
    if (!open || !tip?.find) { setTarget(false); return; }
    const look = () => setTarget(!!findOnPage(tip.find!)); look(); const t = setInterval(look, 700); return () => clearInterval(t);
  }, [open, tip?.id, path]);
  if (!state || !guide || !tip) return null;

  const index = guide.tips.indexOf(tip); const last = index === guide.tips.length - 1;
  if (!open) return <button className="guide-pill" aria-label={`Show tips: ${guide.name}`} title={`Tips: ${guide.name}`} onClick={() => { setUsing(true); setOpen(true); }}><Icon name={guide.icon} size={17} /><span>{guide.name}</span><b>{index + 1}/{guide.tips.length}</b></button>;
  const update = (s: GuideState) => { save(userId, s); setState(s); };
  const next = () => {
    update({ ...state, seen: [...new Set([...state.seen, ...(last ? guide.tips.map((t) => t.id) : [tip.id])])] });
    setAt(last ? null : index + 1); setUsing(true);
  };
  const show = () => { setUsing(true); const el = tip.find && findOnPage(tip.find); if (!el) return; if (window.matchMedia('(max-width:760px)').matches) setOpen(false); pointAt(el); };
  return (
    <section className="guide" aria-label={`Tips: ${guide.name}`} onPointerEnter={() => setUsing(true)} onPointerLeave={() => setUsing(false)} onFocus={() => setUsing(true)}>
      <div className="guide-scene"><GuideScene key={tip.id} name={tip.scene} />
        <span className="guide-name"><Icon name={guide.icon} size={14} />{guide.name}</span>
        <button className="guide-x" aria-label="Close tips" title="Close" onClick={() => setOpen(false)}><Icon name="x" size={16} /></button></div>
      <div className="guide-body" key={tip.id} aria-live="polite">
        <h3>{tip.title}</h3><p>{tip.text}</p>
        {target && <button className="guide-show" onClick={show}>Show me where</button>}
        {tip.link && <button className="guide-show" onClick={() => { next(); go(tip.link![1]); }}>{tip.link[0]}</button>}
      </div>
      <div className="guide-foot">
        {guide.tips.length > 1 ? <div className="guide-dots">{guide.tips.map((t, i) => <button key={t.id} className={i === index ? 'on' : ''} aria-label={`Tip ${i + 1} of ${guide.tips.length}`} aria-current={i === index || undefined} onClick={() => { setAt(i); setUsing(true); }} />)}</div> : <span />}
        <button className="guide-hide" onClick={() => update({ ...state, off: true })}>Turn off tips</button>
        <button className="btn primary sm" onClick={next}>{last ? 'Done' : 'Next'}</button>
      </div>
    </section>
  );
}
