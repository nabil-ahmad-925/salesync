'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { DEV_BYPASS, configureAuth, getAccessToken, login, logout } from '@/lib/auth';
import { get } from '@/lib/api/client';
import type { User } from '@shared/types/user';
import type { Permission } from '@shared/types/permissions';
import { Loading, initials } from './ui';
import { Icon, type IconName } from './icons';

export interface Me { user: User; role: { id: string; name: string } | null; permissions: Permission[] }
const MeContext = createContext<{ me: Me; can: (p: Permission) => boolean } | null>(null);
export const useMe = () => { const c = useContext(MeContext); if (!c) throw new Error('useMe outside AppShell'); return c; };

const CrumbCtx = createContext<(c: string[]) => void>(() => undefined);
                                                                                                   
const SubCtx = createContext<{ open: boolean; setHas: (h: boolean) => void }>({ open: true, setHas: () => undefined });
                                                                                       
export function useCrumbs(...crumbs: string[]) {
  const set = useContext(CrumbCtx); const key = crumbs.join('\u0001');
  useEffect(() => { set(crumbs); return () => set([]); }, [key]);                                                   
}

const NAV: { href: string; label: string; icon: IconName }[] = [
  { href: '/contacts/', label: 'Contacts', icon: 'contacts' }, { href: '/calendar/', label: 'Activities', icon: 'activities' }, { href: '/deals/', label: 'Deals', icon: 'deals' },
  { href: '/leads/', label: 'Leads', icon: 'leads' }, { href: '/insights/', label: 'Insights', icon: 'insights' }, { href: '/inbox/', label: 'Sales Inbox', icon: 'inbox' },
];
const MORE: typeof NAV = [{ href: '/projects/', label: 'Projects', icon: 'projects' }, { href: '/canvas/', label: 'Canvas', icon: 'canvas' }, { href: '/settings/', label: 'Settings', icon: 'settings' }];
const ADD: { label: string; href: string; icon: IconName }[] = [
  { label: 'Deal', href: '/deals/?new=1', icon: 'deals' }, { label: 'Lead', href: '/leads/?new=1', icon: 'leads' }, { label: 'Contact', href: '/contacts/?new=contact', icon: 'contact' },
  { label: 'Organization', href: '/contacts/?new=org', icon: 'org' }, { label: 'Activity', href: '/calendar/?new=1', icon: 'activities' },
];

interface Hit { id: string; name?: string; title?: string }
function GlobalSearch() {
  const [q, setQ] = useState(''); const [res, setRes] = useState<Record<string, Hit[]> | null>(null); const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (q.trim().length < 2) { setRes(null); return; }
    const t = setTimeout(() => { get<Record<string, Hit[]>>('/search', { q }).then(setRes).catch(() => setRes(null)); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => { const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setRes(null); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const groups: [string, string, string][] = [['deals', 'Deals', 'deals'], ['leads', 'Leads', 'leads'], ['contacts', 'Contacts', 'contacts'], ['organizations', 'Organizations', 'organizations']];
  const any = res && groups.some(([k]) => (res[k] ?? []).length);
  return (
    <div className="search" ref={box} role="search">
      <span className="ico"><Icon name="search" size={17} /></span>
      <input placeholder="Search Salesync" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      {res && <div className="results">{!any && <div className="muted" style={{ padding: 10 }}>No matches</div>}
        {groups.map(([k, label, route]) => (res[k] ?? []).length > 0 && <div key={k}><h5>{label}</h5>{res[k]!.map((h) => <a key={h.id} href={`/${route}/${h.id}/`}>{h.name ?? h.title}</a>)}</div>)}</div>}
    </div>
  );
}

export function Pop({ trigger, children, align }: { trigger: (toggle: () => void) => ReactNode; children: ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, [open]);
  return <div style={{ position: 'relative' }} ref={ref}>{trigger(() => setOpen(!open))}{open && <div className="menu" style={align === 'left' ? { left: 0, right: 'auto' } : undefined} onClick={() => setOpen(false)}>{children}</div>}</div>;
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [me, setMe] = useState<Me | null>(null); const [error, setError] = useState<string>(); const [crumbs, setCrumbs] = useState<string[]>([]); const [more, setMore] = useState(false);
  const [subOpen, setSubOpen] = useState(true); const [hasSub, setHasSub] = useState(false);
  useEffect(() => { setSubOpen(localStorage.getItem('subnav') !== 'closed'); }, []);
  useEffect(() => {
    configureAuth();
    (async () => {
      if (!(await getAccessToken())) { await login(); return; }
      try { setMe(await get<Me>('/me')); }
      catch (e) { setError((e as Error).message); }
    })();
  }, []);
  if (error) return <div className="main"><div className="err">Could not load your account: {error}. <button className="btn" onClick={() => logout()}>Sign out</button></div></div>;
  if (!me) return <Loading />;
  const can = (p: Permission) => DEV_BYPASS || me.permissions.includes(p);
  const active = (href: string) => path.startsWith(href.slice(0, -1));
  const current = [...NAV, ...MORE].find((n) => active(n.href));
  const trail = crumbs.length ? crumbs : current ? [current.label] : [];
  return (
    <MeContext.Provider value={{ me, can }}>
      <CrumbCtx.Provider value={setCrumbs}><SubCtx.Provider value={{ open: subOpen, setHas: setHasSub }}>
        <div className="shell">
          <nav className="side" aria-label="Main">
            <div className="logo">salesync</div>
            {NAV.map((n) => <a key={n.href} href={n.href} className={active(n.href) ? 'active' : ''}><Icon name={n.icon} size={20} /><span className="l">{n.label}</span></a>)}
            <a href="#" className={MORE.some((n) => active(n.href)) ? 'active' : ''} onClick={(e) => { e.preventDefault(); setMore(!more); }} aria-expanded={more}><Icon name="more" size={20} /><span className="l">More</span></a>
            {more && MORE.map((n) => <a key={n.href} href={n.href} className={active(n.href) ? 'active' : ''} style={{ marginLeft: 14 }}><Icon name={n.icon} size={18} /><span className="l">{n.label}</span></a>)}
            <div className="spacer" />
          </nav>
          <div className="frame">
            <header className="topbar">
              {hasSub && <button className="collapse-btn" aria-label={subOpen ? 'Hide side panel' : 'Show side panel'} title={subOpen ? 'Hide side panel' : 'Show side panel'} onClick={() => { localStorage.setItem('subnav', subOpen ? 'closed' : 'open'); setSubOpen(!subOpen); }}><Icon name="collapse" size={22} style={subOpen ? undefined : { transform: 'scaleX(-1)' }} /></button>}
              <div className="crumb">{trail.map((c, i) => <span key={c + i} style={{ display: 'contents' }}>{i > 0 && <span className="sep">/</span>}<span className={i < trail.length - 1 ? 'dim' : ''}>{c}</span></span>)}</div>
              <GlobalSearch />
              <Pop trigger={(t) => <button className="round" aria-label="Add new" onClick={t}><Icon name="plus" size={20} /></button>}>
                {ADD.map((a) => <a key={a.label} href={a.href}><Icon name={a.icon} size={16} />{a.label}</a>)}
              </Pop>
              <Pop trigger={(t) => <button className="me" aria-label="Account" onClick={t}>{initials(me.user.name)}</button>}>
                <div style={{ padding: '8px 10px' }}><strong>{me.user.name}</strong><div className="muted" style={{ fontSize: 12 }}>{me.user.email}</div></div>
                <a href="/settings/"><Icon name="settings" size={16} />Settings</a>
                <button onClick={() => void logout()}><Icon name="logout" size={16} />Sign out</button>
              </Pop>
            </header>
            <div className="body"><main className="main">{children}</main></div>
          </div>
        </div>
      </SubCtx.Provider></CrumbCtx.Provider>
    </MeContext.Provider>
  );
}

                                                                                                                  
export function SubLayout({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  const { open, setHas } = useContext(SubCtx);
  useEffect(() => { setHas(true); return () => setHas(false); }, [setHas]);
  return <div style={{ display: 'flex', margin: '-16px -22px -40px', minHeight: 'calc(100vh - 60px)' }}>{open && <aside className="subnav" aria-label="Section">{nav}</aside>}<div style={{ flex: 1, minWidth: 0, padding: '16px 22px 40px' }}>{children}</div></div>;
}
export function SubItem({ icon, on, onClick, children, href }: { icon?: IconName; on?: boolean; onClick?: () => void; children: ReactNode; href?: string }) {
  const body = <>{icon && <Icon name={icon} size={19} />}{children}</>;
  return href ? <a href={href} className={on ? 'on' : ''}>{body}</a> : <button className={`item ${on ? 'on' : ''}`} onClick={onClick}>{body}</button>;
}

                                                                                   
export function ContactsNav({ on }: { on: 'contacts' | 'organizations' }) {
  return <><SubItem icon="contact" on={on === 'contacts'} href="/contacts/">Contacts</SubItem><SubItem icon="org" on={on === 'organizations'} href="/contacts/?tab=organizations">Organizations</SubItem>
    <SubItem icon="timeline" href="/contacts/?tab=timeline">Contacts timeline</SubItem><SubItem icon="merge" href="/contacts/?tab=merge">Merge duplicates</SubItem></>;
}
