'use client';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { get } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { ErrorBox, Loading } from '@/components/ui';
import { useRef_ } from '@/components/Ref';
import { SubItem, SubLayout, useCrumbs } from '@/components/AppShell';
import { Icon } from '@/components/icons';

interface Overview {
  range: { from: string; to: string };
  totals: { reached: number; replies: number; responseRate: number; leadsCreated: number; dealsCreated: number; dealsWon: number; dealsLost: number; wonValue: number; meetingsBooked: number; meetingsLast7Days: number; meetingsLast30Days: number };
  funnel: { stage: string; count: number }[]; daily: { date: string; reached: number; replies: number }[];
  perChannel: { channel: { id: string; name: string; color: string }; reached: number; replies: number; responseRate: number; leads: number; meetings: number; dealsWon: number }[];
}
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));

export default function Insights() {
  const { channels, users, pipelines } = useRef_();
  const [section, setSection] = useState<'overview' | 'channels'>('overview'); useCrumbs('Insights', section === 'overview' ? 'Outreach overview' : 'Channels');
  const [from, setFrom] = useState(daysAgo(29)); const [to, setTo] = useState(daysAgo(0));
  const [channelId, setChannel] = useState(''); const [ownerId, setOwner] = useState(''); const [pipelineId, setPipeline] = useState('');
  const { data, error, loading } = useFetch(() => get<Overview>('/insights/overview', { from, to, channelId, ownerId, pipelineId }), [from, to, channelId, ownerId, pipelineId]);
  const kpi = (label: string, value: string | number, hint?: string) => <div className="kpi" title={hint}><div className="v">{value}</div><div className="l">{label}</div></div>;
  return (
    <SubLayout nav={<><div className="ins-side"><h4><Icon name="insights" size={18} /> Reports <Icon name="chevronDown" size={14} /></h4></div><SubItem icon="insights" on={section === 'overview'} onClick={() => setSection('overview')}>Outreach overview</SubItem><SubItem icon="board" on={section === 'channels'} onClick={() => setSection('channels')}>Channels</SubItem></>}>
      <div className="soft-area">
      <div className="bar"><h1>{section === 'overview' ? 'Outreach overview' : 'Channels'}</h1>
        {[['7d', 6], ['30d', 29], ['90d', 89]].map(([l, n]) => <button key={l as string} className="btn sm" onClick={() => { setFrom(daysAgo(n as number)); setTo(daysAgo(0)); }}>{l}</button>)}
        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><span className="muted">to</span><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        <select value={channelId} onChange={(e) => { setChannel(e.target.value); setPipeline(''); }} aria-label="Channel"><option value="">All channels</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select value={pipelineId} onChange={(e) => { setPipeline(e.target.value); setChannel(''); }} aria-label="Pipeline"><option value="">All pipelines</option>{pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select value={ownerId} onChange={(e) => setOwner(e.target.value)} aria-label="Owner"><option value="">All owners</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
      <ErrorBox error={error} />
      {!data ? (loading ? <Loading /> : null) : <>
        {section === 'overview' && <><div className="kpis">
          {kpi('Reached', data.totals.reached, 'Contacts first contacted in the period')}{kpi('Replies', data.totals.replies, 'Contacts who replied for the first time')}{kpi('Response rate', `${data.totals.responseRate}%`, 'Replies divided by reached')}
          {kpi('Meetings booked (7 days)', data.totals.meetingsLast7Days, 'Counted on the day the meeting was booked')}{kpi('Meetings booked (30 days)', data.totals.meetingsLast30Days)}
          {kpi('Leads created', data.totals.leadsCreated)}{kpi('Deals created', data.totals.dealsCreated)}{kpi('Deals won', data.totals.dealsWon)}{kpi('Deals lost', data.totals.dealsLost)}{kpi('Won value', data.totals.wonValue.toLocaleString())}
        </div>
        <div className="grid2" style={{ marginBottom: 14 }}>
          <div className="card"><h3 style={{ marginTop: 0 }}>Reached and replies per day</h3>
            <div style={{ height: 260 }}><ResponsiveContainer><LineChart data={data.daily}><CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} fontSize={11} /><YAxis allowDecimals={false} fontSize={11} /><Tooltip /><Legend />
              <Line isAnimationActive={false} type="monotone" dataKey="reached" name="Reached" stroke="#2563eb" dot={false} strokeWidth={2} /><Line isAnimationActive={false} type="monotone" dataKey="replies" name="Replies" stroke="#16a34a" dot={false} strokeWidth={2} /></LineChart></ResponsiveContainer></div></div>
          <div className="card"><h3 style={{ marginTop: 0 }}>Funnel</h3>
            <div style={{ height: 260 }}><ResponsiveContainer><BarChart data={data.funnel} layout="vertical" margin={{ left: 20 }}><CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis type="number" allowDecimals={false} fontSize={11} /><YAxis dataKey="stage" type="category" width={80} fontSize={12} /><Tooltip /><Bar isAnimationActive={false} dataKey="count" fill="#2563eb" radius={[0, 4, 4, 0]} /></BarChart></ResponsiveContainer></div></div>
        </div></>}
        <table className="table"><thead><tr><th>Channel</th><th className="num">Reached</th><th className="num">Replies</th><th className="num">Response rate</th><th className="num">Leads</th><th className="num">Meetings</th><th className="num">Deals won</th></tr></thead>
          <tbody>{data.perChannel.map((c) => <tr key={c.channel.id}><td><span className="badge" style={{ background: c.channel.color }}>{c.channel.name}</span></td><td className="num">{c.reached}</td><td className="num">{c.replies}</td><td className="num">{c.responseRate}%</td><td className="num">{c.leads}</td><td className="num">{c.meetings}</td><td className="num">{c.dealsWon}</td></tr>)}</tbody></table>
        <p className="muted">Reached and replies are counted once per contact. Meetings count on the day they were booked, not the day they happen.</p>
      </>}
      </div>
    </SubLayout>
  );
}
