'use client';
import { Fragment, Suspense, createContext, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKey, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { DEV_BYPASS, configureAuth, getAccessToken, login, logout } from '@/lib/auth';
import { ApiError, get, patch } from '@/lib/api/client';
import type { User } from '@shared/types/user';
import type { Permission } from '@shared/types/permissions';
import { Loading, initials } from './ui';
import { allowedFor, homeFor } from '@/lib/routing';
import { Icon, type IconName } from './icons';
import { Pop } from './Menu';
import { RefProvider } from './Ref';
import { go, handleLinkClick, nav, onSamePage, prettyAddress, setPush } from '@/lib/nav';
import { GuideToasts, SampleDataButton, showTipsAgain, type SampleInfo } from './GettingStarted';

export interface Me { user: User; role: { id: string; name: string } | null; permissions: Permission[] }
export { Pop };
const MeContext = createContext<{ me: Me; can: (p: Permission) => boolean; isPlatformAdmin: boolean; refreshMe: () => Promise<void> } | null>(null);
export const useMe = () => { const c = useContext(MeContext); if (!c) throw new Error('useMe outside AppShell'); return c; };

const CrumbCtx = createContext<(c: string[]) => void>(() => undefined);
const SubCtx = createContext<{ open: boolean; over: boolean; close: () => void; setHas: (h: boolean) => void }>({ open: true, over: false, close: () => undefined, setHas: () => undefined });
export function useCrumbs(...crumbs: string[]) {
  const set = useContext(CrumbCtx); const key = crumbs.join('\u0001');
  useEffect(() => { set(crumbs); return () => set([]); }, [key]);                                                   
}

const NAV: { href: string; label: string; icon: IconName }[] = [
  { href: '/contacts/', label: 'Contacts', icon: 'contacts' }, { href: '/calendar/', label: 'Activities', icon: 'activities' }, { href: '/deals/', label: 'Deals', icon: 'deals' },
  { href: '/leads/', label: 'Leads', icon: 'leads' }, { href: '/insights/', label: 'Insights', icon: 'insights' }, { href: '/inbox/', label: 'Sales Inbox', icon: 'inbox' },
  { href: '/projects/', label: 'Projects', icon: 'projects' }, { href: '/canvas/', label: 'Canvas', icon: 'canvas' }, { href: '/settings/', label: 'Settings', icon: 'settings' },
];
const COMPANIES: (typeof NAV)[number] = { href: '/companies/', label: 'Companies', icon: 'org' };
const ADD: { label: string; href: string; icon: IconName; needs: Permission }[] = [
  { label: 'Deal', href: '/deals/?new=1', icon: 'deals', needs: 'deals:create' }, { label: 'Lead', href: '/leads/?new=1', icon: 'leads', needs: 'leads:create' }, { label: 'Contact', href: '/contacts/?new=contact', icon: 'contact', needs: 'contacts:create' },
  { label: 'Organization', href: '/contacts/?new=org', icon: 'org', needs: 'organizations:create' }, { label: 'Activity', href: '/calendar/?new=1', icon: 'activities', needs: 'activities:create' },
];

interface Hit { id: string; name?: string; title?: string }
const GROUPS: [string, string, string][] = [['deals', 'Deals', 'deals'], ['leads', 'Leads', 'leads'], ['contacts', 'Contacts', 'contacts'], ['organizations', 'Organizations', 'organizations']];
function GlobalSearch() {
  const [q, setQ] = useState(''); const [res, setRes] = useState<Record<string, Hit[]> | null>(null); const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle');
  const [open, setOpen] = useState(false); const [wide, setWide] = useState(false); const [at, setAt] = useState(0); const box = useRef<HTMLDivElement>(null); const input = useRef<HTMLInputElement>(null);
  const ready = q.trim().length >= 2;
  useEffect(() => {
    if (!ready) { setRes(null); setState('idle'); return; }
    let live = true; setState('busy');
    const t = setTimeout(() => { get<Record<string, Hit[]>>('/search', { q: q.trim() }).then((r) => { if (live) { setRes(r); setAt(0); setState('idle'); } }).catch(() => { if (live) { setRes(null); setState('error'); } }); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, ready]);
  const shut = () => { setOpen(false); setWide(false); };
  useEffect(() => { const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) shut(); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const hits = res ? GROUPS.flatMap(([k, , route]) => (res[k] ?? []).map((h) => ({ k, id: h.id, name: h.name ?? h.title ?? '', href: `/${route}/${h.id}/` }))) : [];
  const choose = (href: string) => { shut(); setQ(''); input.current?.blur(); go(href); };
  const key = (e: ReactKey<HTMLInputElement>) => {
    if (e.key === 'Escape') { shut(); input.current?.blur(); }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); setOpen(true); setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length); }
    else if (e.key === 'Enter' && hits[at] && state === 'idle') choose(hits[at]!.href);
  };
  return (<>
    <button className="round search-open" aria-label="Search" onClick={() => { setWide(true); setTimeout(() => input.current?.focus(), 0); }}><Icon name="search" size={18} /></button>
    <div className={`search ${wide ? 'wide' : ''}`} ref={box} role="search">
      <span className="ico"><Icon name="search" size={17} /></span>
      <input ref={input} placeholder="Search Salesync" aria-label="Search" role="combobox" aria-expanded={open && ready} aria-controls="search-results" value={q} onFocus={() => setOpen(true)} onKeyDown={key} onChange={(e) => { setQ(e.target.value); setOpen(true); }} />
      {wide && <button className="tbtn search-shut" aria-label="Close search" onClick={shut}><Icon name="x" size={18} /></button>}
      {open && ready && <div className="results" id="search-results">
        {state === 'busy' && <Loading small label="Searching…" />}
        {state === 'error' && <div className="muted" style={{ padding: 10 }}>The search did not work. Please try again.</div>}
        {state !== 'error' && res && hits.length === 0 && state === 'idle' && <div className="muted" style={{ padding: 10 }}>No matches</div>}
        {state !== 'error' && res && GROUPS.map(([k, label]) => hits.some((h) => h.k === k) && <div key={k}><h5>{label}</h5>{hits.filter((h) => h.k === k).map((h) => <a key={h.id} href={h.href} className={hits[at] === h ? 'at' : ''} onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); choose(h.href); }}>{h.name}</a>)}</div>)}</div>}
    </div>
  </>);
}

function Screen({ children }: { children: ReactNode }) {
  const path = usePathname(); const search = useSearchParams().toString(); const sig = `${path}?${search}`;
  const [at, setAt] = useState({ sig, n: 0 });
  if (sig !== at.sig) setAt({ sig, n: nav.pending ? at.n + 1 : at.n });
  useEffect(() => { nav.pending = false; prettyAddress(); }, [at]);
  useEffect(() => { const back = () => { nav.pending = true; }; window.addEventListener('popstate', back); return () => window.removeEventListener('popstate', back); }, []);
  useEffect(() => onSamePage(() => setAt((x) => ({ ...x, n: x.n + 1 }))), []);
  return <Fragment key={at.n}>{children}</Fragment>;
}

const Frame = () => <div className="shell"><div className="side" aria-hidden><div className="logo"><span className="full">salesync</span><span className="mini">s</span></div></div><div className="frame"><header className="topbar" /><Loading /></div></div>;

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname(); const router = useRouter();
  const [me, setMe] = useState<Me | null>(null); const [error, setError] = useState<unknown>(); const [crumbs, setCrumbs] = useState<string[]>([]); const [menuOpen, setMenuOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(true); const [hasSub, setHasSub] = useState(false); const [platform, setPlatform] = useState<boolean | null>(null);
  const [narrow, setNarrow] = useState(false); const [subOver, setSubOver] = useState(false);
  const [sample, setSample] = useState<SampleInfo | null>(null);
  const [mini, setMini] = useState(false);
  useEffect(() => { setSubOpen(localStorage.getItem('subnav') !== 'closed'); setMini(localStorage.getItem('sidemenu') === 'closed'); }, []);
  useEffect(() => { setPush((href) => router.push(href)); window.addEventListener('click', handleLinkClick); return () => { setPush(null); window.removeEventListener('click', handleLinkClick); }; }, [router]);
  useEffect(() => { const q = window.matchMedia('(max-width:1000px)'); const f = () => setNarrow(q.matches); f(); q.addEventListener('change', f); return () => q.removeEventListener('change', f); }, []);
  useEffect(() => {
    if (!menuOpen && !subOver) return;
    const shut = () => { setMenuOpen(false); setSubOver(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') shut(); }; const pick = (e: MouseEvent) => { if ((e.target as Element).closest('.side a, .subnav a, .subnav button')) shut(); };
    window.addEventListener('keydown', key); window.addEventListener('click', pick);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('click', pick); };
  }, [menuOpen, subOver]);
  useEffect(() => {
    configureAuth();
    (async () => {
      if (!(await getAccessToken())) { await login(); return; }
      try {
        const [m, access, samples] = await Promise.all([
          get<Me>('/me'), get<{ isPlatformAdmin: boolean }>('/platform/access').catch(() => ({ isPlatformAdmin: false })),
          get<SampleInfo>('/sample-data').catch(() => null),
        ]);
        setPlatform(access.isPlatformAdmin); setSample(samples); setMe(m);
        // Calendar events are placed in the person's time zone. Without one they would land at UTC hours.
        if (!m.user.timezone) void patch<User>('/me', { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }).then((user) => setMe((x) => x && { ...x, user: { ...x.user, timezone: user.timezone } })).catch(() => undefined);
      }
      catch (e) { setError(e); }
    })();
  }, []);
  const away = !!me && platform !== null && !DEV_BYPASS && !allowedFor(path, platform, me.permissions);
  useEffect(() => { if (away && me && platform !== null) window.location.replace(homeFor(me, platform)); }, [away]);
  const title = crumbs.at(-1) ?? NAV.concat(COMPANIES).find((n) => path.startsWith(n.href.slice(0, -1)))?.label;
  useEffect(() => { document.title = title ? `${title} · Salesync` : 'Salesync'; }, [title]);
  if (error instanceof ApiError && error.status === 403) return <NoAccess />;
  if (error instanceof ApiError && error.status === 401) return <Frame />;
  if (error) return <div className="main"><div className="err">Could not load your account: {(error as Error).message}. <button className="btn" onClick={() => location.reload()}>Try again</button> <button className="btn" onClick={() => logout()}>Sign out</button></div></div>;
  if (!me || platform === null || away) return <Frame />;
  const can = (p: Permission) => DEV_BYPASS || me.permissions.includes(p);
  const active = (href: string) => path.startsWith(href.slice(0, -1));
  const showTeam = can('users:read') && !platform;
  const allowed = (href: string) => DEV_BYPASS || allowedFor(href, false, me.permissions);
  const items = platform ? [COMPANIES] : NAV.filter((n) => allowed(n.href));
  const add = ADD.filter((a) => can(a.needs));
  const canSearch = (['contacts', 'organizations', 'leads', 'deals'] as const).some((area) => can(`${area}:read`));
  const refreshMe = async () => setMe(await get<Me>('/me'));
  const current = items.find((n) => active(n.href));
  const subShown = narrow ? subOver : subOpen;
  const trail = crumbs.length ? crumbs : current ? [current.label] : [];
  // It sits in the menu itself. On a phone the menu is off screen until opened, so the top bar has one too.
  const menuShown = narrow ? menuOpen : !mini; const menuLabel = menuShown ? 'Close menu' : 'Open menu';
  const menuButton = (where: 'on-top' | 'in-side') => <button className={`collapse-btn menu-btn ${where}`} aria-label={menuLabel} title={menuLabel} aria-expanded={menuShown} onClick={() => { if (narrow) { setMenuOpen(!menuOpen); return; } localStorage.setItem('sidemenu', mini ? 'open' : 'closed'); setMini(!mini); }}><Icon name="menu" size={22} /></button>;
  return (
    <MeContext.Provider value={{ me, can, isPlatformAdmin: platform, refreshMe }}>
      <CrumbCtx.Provider value={setCrumbs}><SubCtx.Provider value={{ open: narrow ? subOver : subOpen, over: narrow, close: () => setSubOver(false), setHas: setHasSub }}>
        <div className="shell">
          {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
          <nav className={`side ${menuOpen ? 'open' : ''} ${mini ? 'mini' : ''}`} aria-label="Main">
            <div className="sidehead"><div className="logo"><span className="full">salesync</span><span className="mini" aria-hidden>s</span></div>{menuButton('in-side')}</div>
            {items.map((n) => <a key={n.href} href={n.href} title={n.label} aria-current={active(n.href) ? 'page' : undefined} className={active(n.href) ? 'active' : ''}><Icon name={n.icon} size={20} /><span className="l">{n.label}</span></a>)}
            <div className="spacer" />
            <button className="side-out" title="Sign out" onClick={() => void logout()}><Icon name="logout" size={20} /><span className="l">Sign out</span></button>
          </nav>
          <div className="frame">
            <header className="topbar">
              {menuButton('on-top')}
              {hasSub && <button className="collapse-btn" aria-label={subShown ? 'Hide side panel' : 'Show side panel'} title={subShown ? 'Hide side panel' : 'Show side panel'} onClick={() => { if (narrow) { setSubOver(!subOver); return; } localStorage.setItem('subnav', subOpen ? 'closed' : 'open'); setSubOpen(!subOpen); }}><Icon name="collapse" size={22} style={subShown ? undefined : { transform: 'scaleX(-1)' }} /></button>}
              <div className="crumb">{trail.map((c, i) => <span key={c + i} style={{ display: 'contents' }}>{i > 0 && <span className="sep">/</span>}<span className={i < trail.length - 1 ? 'dim' : 'now'}>{c}</span></span>)}</div>
              {platform ? <div className="grow" style={{ flex: 1 }} /> : <>
                {canSearch ? <GlobalSearch /> : <div style={{ flex: 1 }} />}
                {add.length > 0 && <Pop trigger={(t) => <button className="round" aria-label="Add new" onClick={t}><Icon name="plus" size={20} /></button>}>
                  {add.map((a) => <a key={a.label} href={a.href}><Icon name={a.icon} size={16} />{a.label}</a>)}
                </Pop>}</>}
              <Pop trigger={(t) => <button className="me" aria-label="Account" onClick={t}>{initials(me.user.name)}</button>}>
                <div style={{ padding: '8px 10px' }}><strong>{me.user.name}</strong><div className="muted" style={{ fontSize: 12 }}>{me.user.email}</div></div>
                <a href="/account/"><Icon name="contact" size={16} />My account</a>
                <button onClick={() => showTipsAgain(me.user.id)}><Icon name="info" size={16} />Show tips again</button>
                {showTeam && <a href="/settings/?tab=team"><Icon name="team" size={16} />Team</a>}
                {!platform && <a href="/settings/"><Icon name="settings" size={16} />Settings</a>}
                <button onClick={() => void logout()}><Icon name="logout" size={16} />Sign out</button>
              </Pop>
            </header>
            <div className="body"><main className="main"><Suspense fallback={<Loading />}><RefProvider><Screen>{children}</Screen></RefProvider></Suspense></main></div>
            <div className="corner">{sample && !platform && <SampleDataButton info={sample} />}<GuideToasts userId={me.user.id} path={path} platform={platform} admin={showTeam} sample={sample} /></div>
          </div>
        </div>
      </SubCtx.Provider></CrumbCtx.Provider>
    </MeContext.Provider>
  );
}

function NoAccess() {
  return (
    <div className="main" style={{ display: 'grid', placeItems: 'center', minHeight: '70vh' }}>
      <div className="card" role="alert" style={{ maxWidth: 440, padding: '28px 28px 22px', textAlign: 'center' }}>
        <Icon name="lock" size={28} />
        <h1 style={{ fontSize: 20, margin: '10px 0 6px' }}>Your account isn&apos;t active</h1>
        <p className="muted" style={{ margin: '0 0 18px' }}>Your company&apos;s admin has deactivated your Salesync account, or it hasn&apos;t been set up yet. Ask them to give you access again.</p>
        <button className="btn primary" onClick={() => void logout()}>Sign out</button>
      </div>
    </div>
  );
}

export function SubLayout({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  const { open, over, close, setHas } = useContext(SubCtx);
  useEffect(() => { setHas(true); return () => setHas(false); }, [setHas]);
  return <div className="sublayout">{open && over && <div className="scrim" onClick={close} />}{open && <aside className={`subnav ${over ? 'over' : ''}`} aria-label="Section">{nav}</aside>}<div className="subbody">{children}</div></div>;
}
export function SubItem({ icon, on, onClick, children, href, disabled }: { disabled?: boolean; icon?: IconName; on?: boolean; onClick?: () => void; children: ReactNode; href?: string }) {
  const body = <>{icon && <Icon name={icon} size={19} />}{children}</>;
  return href ? <a href={href} className={on ? 'on' : ''}>{body}</a> : <button className={`item ${on ? 'on' : ''}`} disabled={disabled} onClick={onClick}>{body}</button>;
}

export function ContactsNav({ on }: { on: 'contacts' | 'organizations' }) {
  const { can } = useMe();
  return <>{can('contacts:read') && <SubItem icon="contact" on={on === 'contacts'} href="/contacts/">People</SubItem>}
    {can('organizations:read') && <SubItem icon="org" on={on === 'organizations'} href="/contacts/?tab=organizations">Organizations</SubItem>}
    <SubItem icon="timeline" href="/contacts/?tab=timeline">Contacts timeline</SubItem><SubItem icon="merge" href="/contacts/?tab=merge">Merge duplicates</SubItem></>;
}
