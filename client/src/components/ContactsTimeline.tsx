'use client';
import { useEffect, useMemo, useState } from 'react';
import { get, type Page } from '@/lib/api/client';
import { ErrorBox, Empty } from './ui';
import { Icon, type IconName } from './icons';
import type { Activity } from '@shared/types/activity';
import type { Contact } from '@shared/types/contact';

const TYPE_ICON: Record<string, IconName> = { call: 'phone', meeting: 'meeting', task: 'clock', deadline: 'flag', email: 'mail', lunch: 'lunch' };
const monthKey = (d: string) => d.slice(0, 7);
const monthLabel = (k: string) => new Date(`${k}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });

   
                                                                                                    
                                                                                                     
   
export function ContactsTimeline() {
  const [span, setSpan] = useState(6); const [mine, setMine] = useState(false);
  const [acts, setActs] = useState<Activity[] | null>(null); const [contacts, setContacts] = useState<Contact[]>([]); const [error, setError] = useState<unknown>();
  const months = useMemo(() => {
    const now = new Date(); const out: string[] = [];
    for (let i = span - 1; i >= -2; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
    return out;
  }, [span]);
  useEffect(() => {
    const from = `${months[0]}-01`; const last = months[months.length - 1]!; const [y, m] = last.split('-').map(Number) as [number, number];
    const to = new Date(y, m, 0).toISOString().slice(0, 10);
    Promise.all([get<Page<Activity>>('/activities', { from, to, limit: 500, mine: mine ? 'true' : undefined }), get<Page<Contact>>('/contacts', { limit: 200 })])
      .then(([a, p]) => { setActs(a.items); setContacts(p.items); setError(undefined); }).catch(setError);
  }, [months, mine]);
  const today = new Date().toISOString().slice(0, 10);
  const rows = useMemo(() => {
    const byContact = new Map<string, Activity[]>();
    for (const a of acts ?? []) if (a.contactId) byContact.set(a.contactId, [...(byContact.get(a.contactId) ?? []), a]);
    return [...byContact.entries()].map(([id, list]) => ({ id, name: contacts.find((p) => p.id === id)?.name ?? 'Unknown contact', list }))
      .sort((x, y) => x.name.localeCompare(y.name));
  }, [acts, contacts]);
  const cur = monthKey(today);
  return (
    <>
      <div className="bar">
        <div className="periods">{[3, 6, 12].map((n) => <button key={n} className={span === n ? 'on' : ''} onClick={() => setSpan(n)}>Last {n} months</button>)}</div>
        <div className="grow" />
        <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only my activities</label>
        <span className="muted" style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 13 }}><span><i className="tl-dot done" /> Done</span><span><i className="tl-dot plan" /> Planned</span><span><i className="tl-dot over" /> Overdue</span></span>
      </div>
      <ErrorBox error={error} />
      {acts && rows.length === 0 && <Empty>No activities linked to contacts in this period.</Empty>}
      {rows.length > 0 && <div style={{ overflowX: 'auto' }}><table className="table timeline">
        <thead><tr><th style={{ minWidth: 220 }}>Contact</th>{months.map((k) => <th key={k} className={k === cur ? 'now' : ''} style={{ textAlign: 'center' }}>{monthLabel(k)}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td><a className="plain" href={`/contacts/${r.id}/`}><Icon name="contact" size={15} style={{ verticalAlign: -2, color: 'var(--muted)' }} /> {r.name}</a></td>
          {months.map((k) => { const inMonth = r.list.filter((a) => monthKey(a.dueDate) === k); return (
            <td key={k} className={k === cur ? 'now' : ''} style={{ textAlign: 'center' }}>{inMonth.map((a) => {
              const state = a.done ? 'done' : a.dueDate < today ? 'over' : 'plan';
              return <span key={a.id} className={`tl-mark ${state}`} title={`${a.subject} · ${a.dueDate}${a.done ? ' · done' : ''}`}><Icon name={TYPE_ICON[a.type] ?? 'activities'} size={13} /></span>;
            })}</td>); })}</tr>)}</tbody></table></div>}
    </>
  );
}
