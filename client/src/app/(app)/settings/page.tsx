'use client';
import { useCallback, useEffect, useState } from 'react';
import { del, get, patch, post } from '@/lib/api/client';
import { Button, Empty, ErrorBox, Loading, Tabs } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { ConnectedAccounts } from '@/components/Accounts';
import { PipelineEditor } from '@/components/PipelineEditor';
import type { FieldOption } from '@shared/types/config';
import type { Product } from '@shared/types/product';

type Tab = 'integrations' | 'pipelines' | 'channels' | 'labels' | 'options' | 'products';
interface Col { key: string; label: string; type?: 'text' | 'color' | 'number' | 'checkbox' | 'select'; options?: string[]; required?: boolean }

                                                                                                        
function ConfigList<T extends { id: string }>({ path, cols, filter, defaults, canEdit, transformOut, transformIn }: { path: string; cols: Col[]; filter?: (r: T) => boolean; defaults: Record<string, unknown>; canEdit: boolean; transformOut?: (r: Record<string, unknown>) => Record<string, unknown>; transformIn?: (r: T) => T }) {
  const { reload } = useRef_();
  const [rows, setRows] = useState<T[] | null>(null); const [error, setError] = useState<unknown>(); const [draft, setDraft] = useState<Record<string, unknown>>(defaults);
  const load = useCallback(async () => { try { const items = (await get<{ items: T[] }>(`/${path}`)).items; setRows(transformIn ? items.map(transformIn) : items); } catch (e) { setError(e); } }, [path]);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); setError(undefined); await load(); await reload(); } catch (e) { setError(e); } };
  const out = (r: Record<string, unknown>) => (transformOut ? transformOut(r) : r);
  const cell = (c: Col, v: unknown, set: (v: unknown) => void, disabled: boolean) => c.type === 'checkbox' ? <input type="checkbox" disabled={disabled} checked={!!v} aria-label={c.label} onChange={(e) => set(e.target.checked)} />
    : c.type === 'select' ? <select disabled={disabled} value={String(v ?? '')} aria-label={c.label} onChange={(e) => set(e.target.value)}>{c.options!.map((o) => <option key={o}>{o}</option>)}</select>
    : <input disabled={disabled} type={c.type === 'color' ? 'color' : c.type === 'number' ? 'number' : 'text'} step={c.type === 'number' ? 'any' : undefined} aria-label={c.label} value={String(v ?? '')} onChange={(e) => set(c.type === 'number' ? Number(e.target.value) : e.target.value)} />;
  if (!rows) return error ? <ErrorBox error={error} /> : <Loading />;
  const shown = filter ? rows.filter(filter) : rows;
  return <>
    <ErrorBox error={error} />
    <table className="table"><thead><tr>{cols.map((c) => <th key={c.key}>{c.label}</th>)}<th /></tr></thead><tbody>
      {shown.map((r) => <tr key={r.id}>{cols.map((c) => <td key={c.key}>{cell(c, (r as Record<string, unknown>)[c.key], (v) => setRows(rows.map((x) => (x.id === r.id ? { ...x, [c.key]: v } : x))), !canEdit || c.key === 'key' || c.key === 'fieldKey')}</td>)}
        <td className="actions">{canEdit && <><Button small onClick={() => run(() => patch(`/${path}/${r.id}`, out(Object.fromEntries(cols.filter((c) => c.key !== 'key' && c.key !== 'fieldKey').map((c) => [c.key, (r as Record<string, unknown>)[c.key]])))))}>Save</Button>
          <Button small variant="danger" onClick={() => confirm('Delete this entry? Records that use it keep their stored value.') && run(() => del(`/${path}/${r.id}`))}>Delete</Button></>}</td></tr>)}
      {canEdit && <tr>{cols.map((c) => <td key={c.key}>{cell(c, draft[c.key], (v) => setDraft({ ...draft, [c.key]: v }), false)}</td>)}
        <td><Button small variant="primary" disabled={cols.some((c) => c.required && !String(draft[c.key] ?? '').trim())} onClick={() => run(async () => { await post(`/${path}`, out(draft)); setDraft(defaults); })}>Add</Button></td></tr>}
    </tbody></table>{shown.length === 0 && <Empty>Nothing here yet.</Empty>}</>;
}

const flattenPrice = (p: Product): Product => ({ ...p, amount: p.price.amount, currency: p.price.currency } as Product);

export default function Settings() {
  const { can } = useMe(); const { pipelines, reload } = useRef_(); const manage = can('settings:manage');
  const [tab, setTab] = useState<Tab>('integrations'); const [editPipelines, setEditPipelines] = useState(false);
  const tabs: { id: Tab; label: string }[] = [{ id: 'integrations', label: 'Integrations' }, ...(can('settings:read') ? [{ id: 'pipelines' as Tab, label: 'Pipelines' }, { id: 'channels' as Tab, label: 'Channels' }, { id: 'labels' as Tab, label: 'Labels' }, { id: 'options' as Tab, label: 'Status & Industry' }, { id: 'products' as Tab, label: 'Products' }] : [])];
  return (
    <>
      <div className="bar"><h1>Settings</h1></div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <div style={{ marginTop: 12 }}>
        {tab === 'integrations' && <><p className="muted">Connect your own Google or Microsoft account for Sales Inbox and Calendar. Provider app credentials are held in AWS Secrets Manager, not here.</p><ConnectedAccounts kinds={['mail', 'calendar']} /></>}
        {tab === 'pipelines' && <><p className="muted">Each pipeline has its own stages. A stage that still holds deals cannot be removed until those deals are moved.</p>
          <table className="table"><thead><tr><th>Pipeline</th><th>Stages</th></tr></thead><tbody>{pipelines.map((p) => <tr key={p.id}><td>{p.name}</td><td>{p.stages.map((s) => s.name).join(' → ')}</td></tr>)}</tbody></table>
          {can('pipelines:manage') && <Button variant="primary" onClick={() => setEditPipelines(true)}>Edit pipelines</Button>}
          {editPipelines && <PipelineEditor onClose={() => setEditPipelines(false)} onChanged={() => void reload()} />}</>}
        {tab === 'channels' && <ConfigList path="channels" canEdit={manage} defaults={{ key: '', name: '', color: '#0ea5e9', isActive: true }} cols={[{ key: 'key', label: 'Key (a-z, 0-9, _)', required: true }, { key: 'name', label: 'Name', required: true }, { key: 'color', label: 'Color', type: 'color' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]} />}
        {tab === 'labels' && <ConfigList path="labels" canEdit={manage} defaults={{ name: '', color: '#64748b' }} cols={[{ key: 'name', label: 'Name', required: true }, { key: 'color', label: 'Color', type: 'color' }]} />}
        {tab === 'options' && <ConfigList<FieldOption> path="field-options" canEdit={manage} defaults={{ fieldKey: 'contact.status', label: '', color: '#64748b', isActive: true }} cols={[{ key: 'fieldKey', label: 'Field', type: 'select', options: ['contact.status', 'organization.industry'] }, { key: 'label', label: 'Label', required: true }, { key: 'color', label: 'Color', type: 'color' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]} />}
        {tab === 'products' && <ConfigList<Product> path="products" canEdit={manage} defaults={{ name: '', code: '', unit: '', amount: 0, currency: 'USD', taxPercent: 0, isActive: true }}
          cols={[{ key: 'name', label: 'Name', required: true }, { key: 'code', label: 'Code' }, { key: 'unit', label: 'Unit' }, { key: 'amount', label: 'Price', type: 'number' }, { key: 'currency', label: 'Currency' }, { key: 'taxPercent', label: 'Tax %', type: 'number' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]}
          transformIn={flattenPrice} transformOut={(r) => { const { amount, currency, ...rest } = r; return { ...rest, price: { amount: Number(amount), currency: String(currency || 'USD') } }; }} />}
      </div>
    </>
  );
}
