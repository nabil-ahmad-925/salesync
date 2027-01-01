'use client';
import { useState, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import { Pop, useMe } from './AppShell';
import { useRef_ } from './Ref';
import { Avatar } from './ui';

export function Section({ title, count, tools, defaultOpen = true, children }: { title: string; count?: number; tools?: ReactNode; defaultOpen?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="sect">
      <header onClick={() => setOpen(!open)} role="button" aria-expanded={open} tabIndex={0} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setOpen(!open)}>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={18} />{title}{count !== undefined && <span className="chip">{count}</span>}<span className="grow" />
        {tools && <span className="tools" onClick={(e) => e.stopPropagation()}>{tools}</span>}
      </header>
      {open && <div className="content">{children}</div>}
    </section>
  );
}
/** The first few rows of a list that is already loaded, and a button for the rest. */
export function Some<T>({ rows, step = 10, children }: { rows: T[]; step?: number; children: (row: T) => ReactNode }) {
  const [n, setN] = useState(step); const left = rows.length - n;
  return <>{rows.slice(0, n).map(children)}{left > 0 && <button type="button" className="linkish addline" onClick={() => setN(n + step)}>Show {Math.min(left, step)} more</button>}</>;
}
export const KV = ({ k, children }: { k: string; children: ReactNode }) => <div className="kv"><div className="k">{k}</div><div className="v">{children || children === 0 ? children : '–'}</div></div>;
export const Line = ({ icon, children, action }: { icon: IconName; children: ReactNode; action?: ReactNode }) => <div className="rowline"><span className="ico"><Icon name={icon} size={18} /></span><span>{children}</span>{action && <span className="go">{action}</span>}</div>;
export function Layout({ left, right }: { left: ReactNode; right: ReactNode }) { return <div className="detail"><div className="left">{left}</div><div className="right">{right}</div></div>; }

export function Followers({ ids, canEdit, onChange }: { ids: string[]; canEdit: boolean; onChange: (next: string[]) => void }) {
  const { me } = useMe(); const { users } = useRef_(); const following = ids.includes(me.user.id);
  return (
    <Pop trigger={(t) => <button className="btn" onClick={t}>{ids.length} follower{ids.length === 1 ? '' : 's'} <Icon name="chevronDown" size={14} /></button>}>
      <div style={{ minWidth: 220 }}>
        <div className="muted" style={{ padding: '4px 10px', fontSize: 12, textTransform: 'uppercase', letterSpacing: '.05em' }}>Followers</div>
        {ids.length === 0 && <div className="muted" style={{ padding: '4px 10px' }}>Nobody yet</div>}
        {ids.map((id) => <div key={id} style={{ padding: '6px 10px', display: 'flex', gap: 8, alignItems: 'center' }}><Avatar name={users.find((u) => u.id === id)?.name} />{users.find((u) => u.id === id)?.name ?? 'Former user'}</div>)}
        {canEdit && <><hr /><button className="blue" onClick={() => onChange(following ? ids.filter((x) => x !== me.user.id) : [...ids, me.user.id])}>{following ? 'Unfollow' : 'Follow'}</button></>}
      </div>
    </Pop>
  );
}
