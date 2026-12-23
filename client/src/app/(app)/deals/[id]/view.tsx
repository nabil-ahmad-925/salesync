'use client';
import { useState } from 'react';
import { get, patch, post, put, del } from '@/lib/api/client';
import { useFetch, useRouteId } from '@/lib/hooks';
import { Avatar, Badge, Button, DetailLink, ErrorBox, Field, Loading, Modal, dateOnly, money, useAction } from '@/components/ui';
import { Pop, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Followers, Layout, Line, KV, Section } from '@/components/Detail';
import { useRef_, type PipelineFull } from '@/components/Ref';
import { RecordTabs } from '@/components/RecordTabs';
import { RecordPicker } from '@/components/RecordPicker';
import type { Deal } from '@shared/types/deal';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';
import type { Product } from '@shared/types/product';
import type { DealProduct } from '@shared/types/product';

type DealFull = Deal & { contact: Contact | null; organization: Organization | null; participants: Contact[]; owner: { id: string; name: string } | null; originLead: { id: string; title: string } | null; pipeline: PipelineFull | null };
const daysIn = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));

export default function DealView() {
  const id = useRouteId(); const { can, me } = useMe(); const ref = useRef_(); const a = useAction();
  const { data: d, error, reload } = useFetch(() => (id ? get<DealFull>(`/deals/${id}`) : Promise.resolve(undefined)), [id]);
  const [lost, setLost] = useState(false); const [edit, setEdit] = useState(false); const [products, setProducts] = useState(false);
  useCrumbs('Deals');
  if (error) return <ErrorBox error={error} />;
  if (!d) return <Loading />;
  const stages = d.pipeline?.stages ?? []; const curIdx = stages.findIndex((s) => s.id === d.stageId);
  const act = (fn: () => Promise<unknown>) => a.run(async () => { await fn(); await reload(); });
  const writable = can('deals:write');
  const prob = d.pipeline?.dealProbabilityEnabled ? (d.probability ?? stages[curIdx]?.probability ?? null) : null;
  return (
    <>
      <div className="detail-head">
        <h1>{d.title}</h1>
        <div className="owner"><Avatar name={d.owner?.name} /><div><div className="n">{d.owner?.name}</div><div className="r">Owner</div></div></div>
        <Followers ids={d.followerIds} canEdit={writable} onChange={(next) => act(() => patch(`/deals/${d.id}`, { followerIds: next }))} />
        {writable && d.status === 'open' && <><Button variant="ok" onClick={() => act(() => post(`/deals/${d.id}/won`))}>Won</Button><Button variant="danger" onClick={() => setLost(true)}>Lost</Button></>}
        {writable && d.status !== 'open' && <><Badge color={d.status === 'won' ? '#1f8a3c' : '#d8452f'}>{d.status}</Badge><Button onClick={() => act(() => post(`/deals/${d.id}/reopen`))}>Reopen</Button></>}
        <Pop trigger={(t) => <button className="btn icon" onClick={t} aria-label="More actions"><Icon name="more" size={18} /></button>}>
          {writable && <button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit deal</button>}
          {(can('deals:delete') || (can('deals:delete_own') && d.ownerId === me.user.id)) && <button style={{ color: 'var(--bad)' }} onClick={async () => { if (confirm('Delete this deal?')) { await del(`/deals/${d.id}`); window.location.href = '/deals/'; } }}><Icon name="trash" size={16} /> Delete deal</button>}
        </Pop>
      </div>
      <ErrorBox error={a.error} />
      <div className="stagebar" role="group" aria-label="Stage">
        {stages.map((s, i) => <div key={s.id} className={i < curIdx ? 'done' : i === curIdx ? 'cur' : ''} onClick={() => writable && d.status === 'open' && i !== curIdx && act(() => post(`/deals/${d.id}/move`, { stageId: s.id }))} title={i === curIdx ? `${daysIn(d.stageChangedAt)} days in this stage` : `Move to ${s.name}`}>{i === curIdx ? `${daysIn(d.stageChangedAt)} days · ${s.name}` : s.name}</div>)}</div>
      <div style={{ fontSize: 13, marginBottom: 6 }}><a href="/deals/">{d.pipeline?.name}</a> <span className="muted">→</span> <a href="/deals/">{stages[curIdx]?.name}</a>{prob !== null && <span className="muted"> · {prob}% probability</span>}</div>
      {d.status === 'lost' && d.lostReason && <div className="err">Lost: {d.lostReason}</div>}
      <Layout
        left={<>
          <Section title="Summary" tools={writable && <Pop trigger={(t) => <button className="tbtn" style={{ padding: 2 }} onClick={t} aria-label="Summary actions"><Icon name="more" size={17} /></button>}><button onClick={() => setEdit(true)}><Icon name="pencil" size={16} /> Edit deal</button><button onClick={() => setProducts(true)}><Icon name="dollar" size={16} /> Edit products</button></Pop>}>
            <Line icon="dollar" action={writable && <a href="#" onClick={(e) => { e.preventDefault(); setProducts(true); }}>+ Products</a>}><span style={{ fontSize: 18 }}>{money(d.value)}</span></Line>
            {d.organization && <Line icon="org" action={`${d.contact ? 1 : 0} linked contact`}><DetailLink kind="organizations" id={d.organization.id}>{d.organization.name}</DetailLink></Line>}
            {d.contact && <Line icon="contact" action={writable && <a href="#" onClick={(e) => { e.preventDefault(); document.getElementById('add-participant')?.scrollIntoView({ behavior: 'smooth' }); }}>+ Participants</a>}><DetailLink kind="contacts" id={d.contact.id}>{d.contact.name}</DetailLink></Line>}
            <Line icon="note">{d.labelIds.length ? d.labelIds.map((l) => { const x = ref.labels.find((y) => y.id === l); return x ? <Badge key={l} color={x.color}>{x.name}</Badge> : null; }) : <a href="#" onClick={(e) => { e.preventDefault(); setEdit(true); }}>Add labels</a>}</Line>
            <Line icon="flag">{d.expectedCloseDate ? <>Expected close {dateOnly(d.expectedCloseDate)}</> : <a href="#" onClick={(e) => { e.preventDefault(); setEdit(true); }}>Set expected close date</a>}</Line>
          </Section>
          <Section title="Details" defaultOpen={false}>
            <KV k="Pipeline">{d.pipeline?.name}</KV><KV k="Stage">{stages[curIdx]?.name}</KV><KV k="Owner">{d.owner?.name}</KV>
            {d.pipeline?.dealProbabilityEnabled && <KV k="Probability">{prob !== null ? `${prob}%` : '–'}{d.probability !== null && <span className="muted"> (set on this deal)</span>}</KV>}
            <KV k="Created">{dateOnly(d.createdAt)}</KV><KV k="Activities">{d.doneActivities} done, {d.undoneActivities} to do</KV><KV k="Emails">{d.emailMessagesCount}</KV>
          </Section>
          <Section title="Source" tools={<Icon name="info" size={16} />}>
            <KV k="Source origin">{d.originLead ? 'Converted from a lead' : d.sourceOrigin === 'manual' ? 'Manually created' : d.sourceOrigin}</KV><KV k="Source channel">{ref.channels.find((c) => c.id === d.sourceChannelId)?.name ?? '–'}</KV><KV k="Source channel ID">{d.sourceChannelRef ?? '–'}</KV>
            {d.originLead && <KV k="Original lead"><a href={`/leads/${d.originLead.id}/`}>View original lead ↗</a></KV>}
          </Section>
          <Section title="Contact" defaultOpen={false}>{d.contact ? <><Line icon="contact"><DetailLink kind="contacts" id={d.contact.id}>{d.contact.name}</DetailLink></Line>{d.contact.emails[0] && <Line icon="mail">{d.contact.emails[0].value}</Line>}{d.contact.phones[0] && <Line icon="phone">{d.contact.phones[0].value}</Line>}</> : <span className="muted">No linked contact</span>}</Section>
          <Section title="Participants" count={d.participants.length} tools={writable && <Icon name="plus" size={16} />} defaultOpen={false}>
            {d.participants.map((p) => <Line key={p.id} icon="contact" action={writable && <a href="#" onClick={(e) => { e.preventDefault(); void act(() => patch(`/deals/${d.id}`, { participantIds: d.participantIds.filter((x) => x !== p.id) })); }} aria-label={`Remove ${p.name}`}>Remove</a>}><DetailLink kind="contacts" id={p.id}>{p.name}</DetailLink></Line>)}
            <div id="add-participant">{writable && <RecordPicker label="Add participant" kind="contacts" value={null} onChange={(v) => v && act(() => patch(`/deals/${d.id}`, { participantIds: [...d.participantIds, v.id] }))} />}</div>
          </Section>
          <Section title="Organization" defaultOpen={false}>{d.organization ? <Line icon="org"><DetailLink kind="organizations" id={d.organization.id}>{d.organization.name}</DetailLink></Line> : <span className="muted">None</span>}</Section>
          <Section title="Products" defaultOpen={d.products.length > 0} tools={writable && <button className="btn ghost sm" onClick={() => setProducts(true)}><Icon name="pencil" size={15} /></button>}>
            {d.products.length === 0 ? <span className="muted">No products. The deal value is set by hand.</span> : <table className="table"><thead><tr><th>Product</th><th className="num">Price</th><th className="num">Qty</th><th className="num">Disc %</th><th className="num">Tax %</th></tr></thead>
              <tbody>{d.products.map((p, i) => <tr key={i}><td>{p.name}</td><td className="num">{money(p.price)}</td><td className="num">{p.quantity}</td><td className="num">{p.discountPercent}</td><td className="num">{p.taxPercent}</td></tr>)}</tbody></table>}
          </Section>
          <Section title="Overview" defaultOpen={false} tools={<button className="tbtn" style={{ padding: 2 }} aria-label="Refresh" onClick={() => void reload()}><Icon name="refresh" size={16} /></button>}>
            <KV k="Deal age">{daysIn(d.createdAt)} day{daysIn(d.createdAt) === 1 ? '' : 's'}</KV>
            <KV k="Inactive">{d.lastActivityAt ? `${daysIn(d.lastActivityAt)} days` : 'No activity yet'}</KV>
            <KV k="In this stage">{daysIn(d.stageChangedAt)} days</KV>
            <KV k="Activities">{d.totalActivities} total · {d.doneActivities} done · {d.undoneActivities} to do</KV>
            <KV k="Emails">{d.emailMessagesCount}</KV>
          </Section>
        </>}
        right={<RecordTabs kind="deal" id={d.id} dealId={d.id} contactId={d.contactId} organizationId={d.organizationId} onChanged={reload} />}
      />
      {lost && <LostModal onClose={() => setLost(false)} onLost={(reason) => { setLost(false); void act(() => post(`/deals/${d.id}/lost`, { reason })); }} />}
      {edit && <EditModal deal={d} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
      {products && <ProductsModal deal={d} onClose={() => setProducts(false)} onSaved={() => { setProducts(false); void reload(); }} />}
    </>
  );
}

function LostModal({ onClose, onLost }: { onClose: () => void; onLost: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return <Modal title="Mark deal as lost" onClose={onClose}><Field label="Lost reason"><textarea value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field><div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="danger" onClick={() => onLost(reason)}>Mark as lost</Button></div></Modal>;
}
function EditModal({ deal, onClose, onSaved }: { deal: DealFull; onClose: () => void; onSaved: () => void }) {
  const ref = useRef_(); const a = useAction();
  const [f, setF] = useState({ title: deal.title, amount: String(deal.value.amount), currency: deal.value.currency, expectedCloseDate: deal.expectedCloseDate ?? '', ownerId: deal.ownerId, sourceChannelId: deal.sourceChannelId ?? '', labelIds: deal.labelIds, probability: deal.probability === null ? '' : String(deal.probability) });
  return (
    <Modal title="Edit deal" onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="row"><Field label="Value"><input type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field><Field label="Currency"><input maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field></div>
      <div className="row"><Field label="Owner"><select value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}>{ref.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Expected close"><input type="date" value={f.expectedCloseDate} onChange={(e) => setF({ ...f, expectedCloseDate: e.target.value })} /></Field></div>
      {deal.pipeline?.dealProbabilityEnabled && <Field label="Probability % (blank = use the stage's)"><input type="number" min={0} max={100} value={f.probability} onChange={(e) => setF({ ...f, probability: e.target.value })} /></Field>}
      <Field label="Source channel"><select value={f.sourceChannelId} onChange={(e) => setF({ ...f, sourceChannelId: e.target.value })}><option value="">–</option>{ref.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Labels"><div className="chips">{ref.labels.filter((l) => l.entityTypes.includes('deal')).map((l) => <label key={l.id} className="chip"><input type="checkbox" checked={f.labelIds.includes(l.id)} onChange={(e) => setF({ ...f, labelIds: e.target.checked ? [...f.labelIds, l.id] : f.labelIds.filter((x) => x !== l.id) })} /> {l.name}</label>)}</div></Field>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.title.trim()} onClick={() => a.run(async () => {
                                                                                                                      
        await patch(`/deals/${deal.id}`, { title: f.title, value: { amount: Number(f.amount), currency: f.currency }, ownerId: f.ownerId, expectedCloseDate: f.expectedCloseDate || null, sourceChannelId: f.sourceChannelId || null, labelIds: f.labelIds, probability: f.probability === '' ? null : Number(f.probability), version: deal.version });
        onSaved();
      })}>Save</Button></div>
    </Modal>
  );
}
function ProductsModal({ deal, onClose, onSaved }: { deal: DealFull; onClose: () => void; onSaved: () => void }) {
  const a = useAction();
  const { data: catalog } = useFetch(() => get<{ items: Product[] }>('/products').catch(() => ({ items: [] as Product[] })), []);
  const [rows, setRows] = useState<DealProduct[]>(deal.products);
  const set = (i: number, p: Partial<DealProduct>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <Modal title="Products" onClose={onClose} wide>
      <ErrorBox error={a.error} />
      {rows.map((r, i) => <div className="row" key={i} style={{ marginBottom: 6 }}><input value={r.name} onChange={(e) => set(i, { name: e.target.value })} aria-label="Name" /><input type="number" min={0} value={r.price.amount} onChange={(e) => set(i, { price: { ...r.price, amount: Number(e.target.value) } })} aria-label="Price" />
        <input type="number" min={1} value={r.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} aria-label="Quantity" /><input type="number" min={0} max={100} value={r.discountPercent} onChange={(e) => set(i, { discountPercent: Number(e.target.value) })} aria-label="Discount %" />
        <input type="number" min={0} max={100} value={r.taxPercent} onChange={(e) => set(i, { taxPercent: Number(e.target.value) })} aria-label="Tax %" /><Button small onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove product">✕</Button></div>)}
      <div className="row" style={{ alignItems: 'center' }}>
        <select aria-label="Add from catalog" value="" onChange={(e) => { const p = catalog?.items.find((x) => x.id === e.target.value); if (p) setRows([...rows, { productId: p.id, name: p.name, price: p.price, quantity: 1, discountPercent: 0, taxPercent: p.taxPercent }]); }}><option value="">Add from catalog…</option>{catalog?.items.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.name} ({money(p.price)})</option>)}</select>
      </div>
      <p className="muted">With products, the deal value is the total after discount and tax, in the first product’s currency.</p>
      <div className="actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} onClick={() => a.run(async () => { await put(`/deals/${deal.id}/products`, { products: rows }); onSaved(); })}>Save</Button></div>
    </Modal>
  );
}
