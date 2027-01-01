'use client';
import { ask, notify } from '@/lib/feedback';
import { useEffect, useState } from 'react';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { usePages } from '@/lib/paging';
import { Pager } from '@/components/Pager';
import { IconAction, Button, Empty, ErrorBox, Loading, Tabs, Updating } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { useRef_ } from '@/components/Ref';
import { ConnectedAccounts } from '@/components/Accounts';
import { PipelineEditor } from '@/components/PipelineEditor';
import { TeamSettings } from '@/components/TeamSettings';
import { RolesSettings } from '@/components/RolesSettings';
import type { FieldOption } from '@shared/types/config';

type Tab = 'team' | 'roles' | 'integrations' | 'pipelines' | 'channels' | 'labels' | 'options';
interface Col { key: string; label: string; type?: 'text' | 'color' | 'number' | 'checkbox' | 'select'; options?: string[]; required?: boolean }

const OPTION_LABEL: Record<string, string> = { 'contact.status': 'Contact status', 'organization.industry': 'Organization industry' };

function ConfigList<T extends { id: string }>({ path, cols, defaults }: { path: string; cols: Col[]; defaults: Record<string, unknown> }) {
  const { reload } = useRef_(); const { can } = useMe();
  const canAdd = can('settings:create'), canEdit = can('settings:update'), canRemove = can('settings:delete');
  const list = usePages<T>((cursor, limit) => get<Page<T>>(`/${path}`, { cursor, limit }), [path]); const rows = list.items; const [error, setError] = useState<unknown>(); const [draft, setDraft] = useState<Record<string, unknown>>(defaults);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, done: string, fn: () => Promise<unknown>) => { setBusy(key); try { await fn(); setError(undefined); await list.reload(); await reload(); notify(done); } catch (e) { setError(e); } finally { setBusy(null); } };
  const cell = (c: Col, v: unknown, set: (v: unknown) => void, disabled: boolean) => c.type === 'checkbox' ? <input type="checkbox" disabled={disabled} checked={!!v} aria-label={c.label} onChange={(e) => set(e.target.checked)} />
    : c.type === 'select' ? <select disabled={disabled} value={String(v ?? '')} aria-label={c.label} onChange={(e) => set(e.target.value)}>{c.options!.map((o) => <option key={o} value={o}>{OPTION_LABEL[o] ?? o}</option>)}</select>
    : <input disabled={disabled} type={c.type === 'color' ? 'color' : c.type === 'number' ? 'number' : 'text'} step={c.type === 'number' ? 'any' : undefined} aria-label={c.label} value={String(v ?? '')} onChange={(e) => set(c.type === 'number' ? Number(e.target.value) : e.target.value)} />;
  if (!rows.length && (list.loading || list.error)) return list.error ? <ErrorBox error={list.error} /> : <Loading />;
  return <>
    <ErrorBox error={error ?? list.error} />
    <Updating on={list.loading}><div className="tablewrap"><table className="table config cards"><thead><tr>{cols.map((c) => <th key={c.key}>{c.label}</th>)}<th /></tr></thead><tbody>
      {rows.map((r) => <tr key={r.id}>{cols.map((c) => <td key={c.key} data-label={c.label}>{cell(c, (r as Record<string, unknown>)[c.key], (v) => list.setItems((all) => all.map((x) => (x.id === r.id ? { ...x, [c.key]: v } : x))), !canEdit || c.key === 'key' || c.key === 'fieldKey')}</td>)}
        <td><div className="rowacts">{canEdit && <Button small busy={busy === `save${r.id}`} disabled={!!busy} onClick={() => run(`save${r.id}`, 'Saved.', () => patch(`/${path}/${r.id}`, Object.fromEntries(cols.filter((c) => c.key !== 'key' && c.key !== 'fieldKey').map((c) => [c.key, (r as Record<string, unknown>)[c.key]]))))}>Save</Button>}
          {canRemove && <IconAction danger icon="trash" label="Delete" onClick={async () => { if (await ask('Delete this entry? Records that use it keep their stored value.')) void run(`del${r.id}`, 'Deleted.', () => del(`/${path}/${r.id}`)); }} busy={busy === `del${r.id}`} disabled={!!busy} />}</div></td></tr>)}
      {canAdd && <tr className="addrow">{cols.map((c) => <td key={c.key} data-label={c.label}>{cell(c, draft[c.key], (v) => setDraft({ ...draft, [c.key]: v }), false)}</td>)}
        <td><Button small variant="primary" busy={busy === 'new'} disabled={!!busy || cols.some((c) => c.required && !String(draft[c.key] ?? '').trim())} onClick={() => run('new', 'Added.', async () => { await post(`/${path}`, draft); setDraft(defaults); })}>Add</Button></td></tr>}
    </tbody></table></div></Updating><Pager {...list.pager} />{rows.length === 0 && <Empty>Nothing here yet.</Empty>}</>;
}

export default function Settings() {
  const { can, isPlatformAdmin } = useMe(); const { pipelines, reload } = useRef_();
  const showTeam = can('users:read') && !isPlatformAdmin;
  const showRoles = can('roles:read') && !isPlatformAdmin;
  const showAccounts = can('calendar:own') || can('inbox:own');
  const accountKinds = [...(can('inbox:own') ? ['mail' as const] : []), ...(can('calendar:own') ? ['calendar' as const] : [])];
  const [tab, setTab] = useState<Tab>('integrations'); const [editPipelines, setEditPipelines] = useState(false);
  useEffect(() => { const t = new URLSearchParams(window.location.search).get('tab'); const known = tabs.find((x) => x.id === t); if (known) setTab(known.id); }, [showTeam]);
  const tabs: { id: Tab; label: string }[] = [...(showTeam ? [{ id: 'team' as Tab, label: 'Team' }] : []), ...(showRoles ? [{ id: 'roles' as Tab, label: 'Roles' }] : []), ...(showAccounts ? [{ id: 'integrations' as Tab, label: 'Integrations' }] : []), ...(can('settings:read') ? [{ id: 'pipelines' as Tab, label: 'Pipelines' }, { id: 'channels' as Tab, label: 'Channels' }, { id: 'labels' as Tab, label: 'Labels' }, { id: 'options' as Tab, label: 'Status & Industry' }] : [])];
  const current = tabs.some((t) => t.id === tab) ? tab : tabs[0]?.id;
  return (
    <>
      <Tabs tabs={tabs} value={current} onChange={setTab} />
      {tabs.length === 0 && <Empty>Your role has no settings. Your name and time zone are under My account.</Empty>}
      <div style={{ marginTop: 12 }}>
        {current === 'team' && <TeamSettings />}
        {current === 'roles' && <RolesSettings />}
        {current === 'integrations' && <><p className="muted">Connect your own Google or Microsoft account for Sales Inbox and Calendar.</p><ConnectedAccounts kinds={accountKinds} /></>}
        {current === 'pipelines' && <><p className="muted">Each pipeline has its own stages. A stage that still holds deals cannot be removed until those deals are moved.</p>
          <div className="tablewrap" style={{ marginBottom: 12 }}><table className="table"><thead><tr><th>Pipeline</th><th>Stages</th></tr></thead><tbody>{pipelines.map((p) => <tr key={p.id}><td>{p.name}</td><td>{p.stages.map((s) => s.name).join(' → ')}</td></tr>)}</tbody></table></div>
          {(can('pipelines:create') || can('pipelines:update')) && <Button variant="primary" onClick={() => setEditPipelines(true)}>Edit pipelines</Button>}
          {editPipelines && <PipelineEditor onClose={() => setEditPipelines(false)} onChanged={() => void reload()} />}</>}
        {current === 'channels' && <ConfigList path="channels" defaults={{ key: '', name: '', color: '#0ea5e9', isActive: true }} cols={[{ key: 'key', label: 'Key (a-z, 0-9, _)', required: true }, { key: 'name', label: 'Name', required: true }, { key: 'color', label: 'Color', type: 'color' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]} />}
        {current === 'labels' && <ConfigList path="labels" defaults={{ name: '', color: '#64748b' }} cols={[{ key: 'name', label: 'Name', required: true }, { key: 'color', label: 'Color', type: 'color' }]} />}
        {current === 'options' && <ConfigList<FieldOption> path="field-options" defaults={{ fieldKey: 'contact.status', label: '', color: '#64748b', isActive: true }} cols={[{ key: 'fieldKey', label: 'Field', type: 'select', options: ['contact.status', 'organization.industry'] }, { key: 'label', label: 'Label', required: true }, { key: 'color', label: 'Color', type: 'color' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]} />}
      </div>
    </>
  );
}
