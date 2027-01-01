'use client';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { get } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { localDay } from '@/lib/dates';
import { Empty, ErrorBox, Loading, Updating } from '@/components/ui';
import { useRef_ } from '@/components/Ref';
import { SubItem, SubLayout, useCrumbs } from '@/components/AppShell';
import { Icon } from '@/components/icons';

interface Overview {
  range: { from: string; to: string };
  totals: { reached: number; replies: number; responseRate: number; leadsCreated: number; dealsCreated: number; dealsWon: number; dealsLost: number; wonValue: number; meetingsBooked: number; meetingsLast7Days: number; meetingsLast30Days: number };
  funnel: { stage: string; count: number }[]; daily: { date: string; reached: number; replies: number }[];
  perChannel: { channel: { id: string; name: string; color: string }; reached: number; replies: number; responseRate: number; leads: number; meetings: number; dealsWon: number }[];
}
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return localDay(d); };
const shortDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '–');

function ChannelsView({ rows }: { rows: Overview['perChannel'] }) {
  if (rows.length === 0) return <Empty>No active channels. Add one in Settings → Channels.</Empty>;
  const chart = rows.map((c) => ({ name: c.channel.name, Reached: c.reached, Replies: c.replies, Leads: c.leads, Meetings: c.meetings, 'Deals won': c.dealsWon }));
  return <>
    <div className="kpis">{rows.map((c) => <div className="kpi" key={c.channel.id}>
      <div className="l" style={{ marginBottom: 6 }}><span className="badge" style={{ background: c.channel.color }}>{c.channel.name}</span></div>
      <div className="v">{c.responseRate}%</div><div className="l">Response rate</div>
      <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{c.reached} reached · {c.replies} replies · {c.dealsWon} won</div>
    </div>)}</div>
    <div className="card" style={{ marginBottom: 14 }}><h3 style={{ marginTop: 0 }}>Channel comparison</h3>
      <div style={{ height: 280 }}><ResponsiveContainer><BarChart data={chart}><CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis dataKey="name" fontSize={12} /><YAxis allowDecimals={false} fontSize={11} /><Tooltip /><Legend />
        <Bar isAnimationActive={false} dataKey="Reached" fill="#2563eb" radius={[4, 4, 0, 0]} /><Bar isAnimationActive={false} dataKey="Replies" fill="#16a34a" radius={[4, 4, 0, 0]} />
        <Bar isAnimationActive={false} dataKey="Leads" fill="#d97706" radius={[4, 4, 0, 0]} /><Bar isAnimationActive={false} dataKey="Meetings" fill="#7c3aed" radius={[4, 4, 0, 0]} /><Bar isAnimationActive={false} dataKey="Deals won" fill="#dc2626" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div></div>
    <div className="tablewrap"><table className="table"><thead><tr><th>Channel</th><th className="num">Reached</th><th className="num">Replies</th><th className="num">Response rate</th><th className="num">Leads</th><th className="num">Meetings</th><th className="num">Deals won</th><th className="num" title="Deals won divided by reached">Won / reached</th></tr></thead>
      <tbody>{rows.map((c) => <tr key={c.channel.id}><td><span className="badge" style={{ background: c.channel.color }}>{c.channel.name}</span></td><td className="num">{c.reached}</td><td className="num">{c.replies}</td><td className="num">{c.responseRate}%</td><td className="num">{c.leads}</td><td className="num">{c.meetings}</td><td className="num">{c.dealsWon}</td><td className="num">{pct(c.dealsWon, c.reached)}</td></tr>)}</tbody></table></div>
  </>;
}

export default function Insights() {
  const { channels, pipelines } = useRef_();
  const [section, setSection] = useState<'overview' | 'channels'>('overview'); useCrumbs('Insights', section === 'overview' ? 'Outreach overview' : 'Channels');
  const [from, setFrom] = useState(daysAgo(29)); const [to, setTo] = useState(daysAgo(0));
  const [channelId, setChannel] = useState(''); const [pipelineId, setPipeline] = useState('');
  const { data, error, loading } = useFetch(() => get<Overview>('/insights/overview', { from, to, channelId, pipelineId }), [from, to, channelId, pipelineId]);
  const kpi = (label: string, value: string | number, hint?: string) => <div className="kpi" title={hint}><div className="v">{value}</div><div className="l">{label}</div></div>;
  return (
    <SubLayout nav={<><div className="ins-side"><h4><Icon name="insights" size={18} /> Reports</h4></div><SubItem icon="insights" on={section === 'overview'} onClick={() => setSection('overview')}>Outreach overview</SubItem><SubItem icon="board" on={section === 'channels'} onClick={() => setSection('channels')}>Channels</SubItem></>}>
      <div className="soft-area">
      <div className="bar">
        {[['7 days', 6], ['30 days', 29], ['90 days', 89]].map(([l, n]) => <button key={l as string} className={`btn sm ${from === daysAgo(n as number) && to === daysAgo(0) ? 'on' : ''}`} onClick={() => { setFrom(daysAgo(n as number)); setTo(daysAgo(0)); }}>{l}</button>)}
        <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label="From" /><span className="muted">to</span><input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} aria-label="To" />
        <select value={channelId} onChange={(e) => { setChannel(e.target.value); setPipeline(''); }} aria-label="Channel" title="Choosing a channel clears the pipeline filter"><option value="">All channels</option>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select value={pipelineId} onChange={(e) => { const p = pipelines.find((x) => x.id === e.target.value); setPipeline(e.target.value); setChannel(p?.defaultChannelId ?? ''); }} aria-label="Pipeline" title="A pipeline also filters to its default channel"><option value="">All pipelines</option>{pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </div>
      <ErrorBox error={error} />
      {!data ? (loading ? <Loading /> : null) : <Updating on={loading}>
        {section === 'overview' && <><div className="kpis">
          {kpi('Reached', data.totals.reached, 'Contacts first contacted in the period')}{kpi('Replies', data.totals.replies, 'Contacts who replied for the first time')}{kpi('Response rate', `${data.totals.responseRate}%`, 'Replies divided by reached')}
          {kpi('Meetings booked (7 days)', data.totals.meetingsLast7Days, 'Counted on the day the meeting was booked')}{kpi('Meetings booked (30 days)', data.totals.meetingsLast30Days)}
          {kpi('Leads created', data.totals.leadsCreated)}{kpi('Deals created', data.totals.dealsCreated)}{kpi('Deals won', data.totals.dealsWon)}{kpi('Deals lost', data.totals.dealsLost)}{kpi('Won value', data.totals.wonValue.toLocaleString())}
        </div>
        <div className="grid2" style={{ marginBottom: 14 }}>
          <div className="card"><h3 style={{ marginTop: 0 }}>Reached and replies per day</h3>
            <div style={{ height: 260 }}><ResponsiveContainer><LineChart data={data.daily}><CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis dataKey="date" tickFormatter={shortDay} minTickGap={18} fontSize={11} /><YAxis allowDecimals={false} fontSize={11} /><Tooltip labelFormatter={(d) => shortDay(String(d))} /><Legend />
              <Line isAnimationActive={false} type="monotone" dataKey="reached" name="Reached" stroke="#2563eb" dot={false} strokeWidth={2} /><Line isAnimationActive={false} type="monotone" dataKey="replies" name="Replies" stroke="#16a34a" dot={false} strokeWidth={2} /></LineChart></ResponsiveContainer></div></div>
          <div className="card"><h3 style={{ marginTop: 0 }}>Funnel</h3>
            <div style={{ height: 260 }}><ResponsiveContainer><BarChart data={data.funnel} layout="vertical" margin={{ left: 20 }}><CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis type="number" allowDecimals={false} fontSize={11} /><YAxis dataKey="stage" type="category" width={80} fontSize={12} /><Tooltip /><Bar isAnimationActive={false} dataKey="count" fill="#2563eb" radius={[0, 4, 4, 0]} /></BarChart></ResponsiveContainer></div></div>
        </div></>}
        {section === 'channels' && <ChannelsView rows={data.perChannel} />}
        <p className="muted">Reached and replies are counted once per contact. Meetings count on the day they were booked, not the day they happen.</p>
      </Updating>}
      </div>
    </SubLayout>
  );
}
