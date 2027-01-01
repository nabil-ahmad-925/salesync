'use client';
import { ask, notify, notifyError } from '@/lib/feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, post, type Page } from '@/lib/api/client';
import { useDebounced } from '@/lib/hooks';
import { IconAction, Badge, Button, Empty, ErrorBox, activityDate, dateTime, money } from '@/components/ui';
import { Pop, SubItem, SubLayout, useCrumbs, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import { useRef_ } from '@/components/Ref';
import { FilterMenu, ListTable, useColumns, type AdHoc, type ColumnDef } from '@/components/ListToolbar';
import { type LeadFull, LeadDrawer, LeadForm } from '@/components/LeadParts';
import type { Lead } from '@shared/types/lead';

const FIELDS = [{ key: 'title', label: 'Title', type: 'text' as const }, { key: 'value.amount', label: 'Value', type: 'number' as const }, { key: 'totalActivities', label: 'Total activities', type: 'number' as const }, { key: 'sourceOrigin', label: 'Source origin', type: 'text' as const }];
const ORIGIN: Record<string, string> = { manual: 'Manually created', import: 'Import', api: 'API', web_form: 'Web form', integration: 'Integration' };

export default function Leads() {
  const { can, me } = useMe(); const ref = useRef_();
  const [archived, setArchived] = useState(false); const [mine, setMine] = useState(false); const [q, setQ] = useState(''); const dq = useDebounced(q);
  useCrumbs('Leads', archived ? 'Leads Archive' : 'Leads Inbox');
  const [saved, setSaved] = useState(''); const [adhoc, setAdhoc] = useState<AdHoc | null>(null); const [labelId, setLabel] = useState('');
  const [form, setForm] = useState(false); const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => { const sp = new URLSearchParams(window.location.search); if (sp.get('new')) setForm(true); if (sp.get('open')) setOpenId(sp.get('open')); }, []);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const list = usePages<Lead>((cursor, limit) => get<Page<Lead>>('/leads', { archived: archived || undefined, mine: mine || undefined, q: dq.length >= 2 ? dq : undefined, labelId, savedFilterId: saved, filter: adhoc ? JSON.stringify(adhoc) : undefined, cursor, limit }), [archived, mine, dq, labelId, saved, adhoc]);
  const { items, loading, error, reload: load } = list;
  useEffect(() => { setSel(new Set()); }, [archived, mine, dq, labelId, saved, adhoc, list.pager.page]);

  const [bulkBusy, setBulkBusy] = useState(false); const [bulkMsg, setBulkMsg] = useState<string>();
  const chosen = items.filter((l) => sel.has(l.id));
  const canDeleteLead = (l: Lead) => can('leads:delete') || (can('leads:delete_own') && l.ownerId === me.user.id);
  const archivable = chosen.filter((l) => !(archived && l.convertedDealId));
  const deletable = chosen.filter(canDeleteLead);
  async function bulk(verb: string, targets: Lead[], call: (l: Lead) => Promise<unknown>) {
    setBulkBusy(true); setBulkMsg(undefined);
    let failed = 0;
    for (const l of targets) { try { await call(l); } catch { failed++; } }
    const skipped = chosen.length - targets.length; const done = targets.length - failed;
    setBulkMsg(`${done} lead${done === 1 ? '' : 's'} ${verb}.${failed ? ` ${failed} failed.` : ''}${skipped ? ` ${skipped} skipped (not allowed).` : ''}`);
    setSel(new Set()); setBulkBusy(false); await load();
  }
  const [going, setGoing] = useState<string | null>(null); const [editing, setEditing] = useState<LeadFull | null>(null);
  const onRow = async (id: string, fn: () => Promise<unknown>) => { setGoing(id); try { await fn(); } catch (e) { notifyError(e); } finally { setGoing(null); } };
  const edit = (l: Lead) => onRow(l.id, async () => setEditing(await get<LeadFull>(`/leads/${l.id}`)));
  const remove = async (l: Lead) => { if (await ask(`Delete ${l.title}?`)) await onRow(l.id, async () => { await del(`/leads/${l.id}`); notify(`${l.title} was deleted.`); await load(); }); };
  const defs: ColumnDef<Lead>[] = [
    { key: 'title', label: 'Title', render: (l) => <a className="plain" href={`/leads/${l.id}/`} onClick={(e) => { e.preventDefault(); setOpenId(l.id); }}>{l.title}</a> },
    { key: 'next', label: 'Next activity', render: (l) => (l.nextActivityAt ? activityDate(l.nextActivityAt) : <span className="warn"><Icon name="warning" size={15} /> No activity</span>) },
    { key: 'labels', label: 'Labels', render: (l) => l.labelIds.map((id) => { const x = ref.labels.find((y) => y.id === id); return x ? <Badge key={id} color={x.color}>{x.name}</Badge> : null; }) },
    { key: 'value', label: 'Value', num: true, render: (l) => money(l.value), defaultOff: true },
    { key: 'origin', label: 'Source origin', render: (l) => <span style={{ whiteSpace: 'nowrap' }}><Icon name="contact" size={15} style={{ verticalAlign: -2 }} /> {ORIGIN[l.sourceOrigin]}</span> },
    { key: 'channel', label: 'Source channel', render: (l) => ref.channels.find((c) => c.id === l.sourceChannelId)?.name ?? '', defaultOff: true },
    { key: 'created', label: 'Lead created', render: (l) => <span style={{ whiteSpace: 'nowrap' }}>{dateTime(l.createdAt)}</span> }, { key: 'owner', label: 'Owner', render: (l) => ref.users.find((u) => u.id === l.ownerId)?.name ?? '' },
  ];
  const { cols: chosenCols, visible, save } = useColumns('leads.list', defs);
  const outcome: ColumnDef<Lead> = { key: 'outcome', label: 'Outcome', render: (l) => (l.convertedDealId ? <a href={`/deals/${l.convertedDealId}/`}>Converted to deal</a> : 'Archived') };
  const cols = archived ? [chosenCols[0]!, outcome, ...chosenCols.slice(1).filter((c) => c.key !== 'next')] : chosenCols;
  return (
    <SubLayout nav={<><SubItem icon="inboxTray" on={!archived} onClick={() => setArchived(false)}>Leads Inbox</SubItem><SubItem icon="archive" on={archived} onClick={() => setArchived(true)}>Leads Archive</SubItem></>}>
      <div className="bar">
        <div className="seg" role="group" aria-label="Inbox or archive"><button className={!archived ? 'on' : ''} title="Leads Inbox" aria-label="Leads Inbox" onClick={() => setArchived(false)}><Icon name="inboxTray" /></button><button className={archived ? 'on' : ''} title="Archive" aria-label="Archive" onClick={() => setArchived(true)}><Icon name="archive" /></button></div>
        {can('leads:create') && <div className="split green"><Button variant="primary" onClick={() => setForm(true)}><Icon name="plus" size={16} /> Lead</Button>
          <Pop trigger={(t) => <Button variant="primary" aria-label="More add options" onClick={t}><Icon name="chevronDown" size={14} /></Button>}><button onClick={() => setForm(true)}><Icon name="plus" size={16} /> Add lead</button><a href="/contacts/?tab=contacts"><Icon name="contact" size={16} /> Create a lead from a contact</a></Pop></div>}
        <div className="grow" /><span className="count"><b style={{ fontWeight: 600 }}>{loading && !items.length ? '–' : list.seen}{list.more ? '+' : ''} lead{list.seen === 1 ? '' : 's'}</b></span>
        <Pop trigger={(t) => <button className={`btn ${labelId ? 'on' : ''}`} onClick={t}><Icon name="tag" size={16} /> {ref.labels.find((x) => x.id === labelId)?.name ?? 'All labels'} <Icon name="chevronDown" size={14} /></button>}>
          <button onClick={() => setLabel('')} style={{ justifyContent: 'space-between' }}>All labels{!labelId && <Icon name="check" size={16} />}</button>
          {ref.labels.filter((l) => l.entityTypes.includes('lead')).map((l) => <button key={l.id} onClick={() => setLabel(l.id)} style={{ justifyContent: 'space-between' }}><Badge color={l.color}>{l.name}</Badge>{labelId === l.id && <Icon name="check" size={16} />}</button>)}
        </Pop>
        <FilterMenu entityType="lead" fields={FIELDS} savedId={saved} setSavedId={setSaved} adhoc={adhoc} setAdhoc={setAdhoc} quickActive={!!(q || mine)} onClearQuick={() => { setQ(''); setMine(false); }}>
          <input placeholder="Title contains (2+ letters)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search leads" />
          <label style={{ display: 'flex', gap: 8 }}><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only my leads</label>
        </FilterMenu>
        <Pop trigger={(t) => <button className="btn icon" aria-label="More" onClick={t}><Icon name="more" size={16} /></button>}>
          <button onClick={() => setArchived(!archived)}><Icon name={archived ? 'inboxTray' : 'archive'} size={16} /> {archived ? 'Show Leads Inbox' : 'Show archived leads'}</button>
        </Pop>
      </div>
      <ErrorBox error={error} />
      {bulkMsg && <div className="muted" role="status" style={{ margin: '0 0 8px' }}>{bulkMsg} <button className="linkish" onClick={() => setBulkMsg(undefined)}>Dismiss</button></div>}
      {sel.size > 0 && <div className="bar bulk" role="toolbar" aria-label="Selected leads">
        <b style={{ fontWeight: 600 }}>{sel.size} selected</b>
        {can('leads:update') && <Button small busy={bulkBusy} disabled={!archivable.length} onClick={() => void bulk(archived ? 'unarchived' : 'archived', archivable, (l) => post(`/leads/${l.id}/${archived ? 'unarchive' : 'archive'}`))}>
          <Icon name={archived ? 'inboxTray' : 'archive'} size={15} /> {archived ? 'Unarchive' : 'Archive'}</Button>}
        {(can('leads:delete') || can('leads:delete_own')) && <Button small variant="danger" busy={bulkBusy} disabled={!deletable.length}
          title={deletable.length < chosen.length ? 'You can delete only your own leads' : undefined}
          onClick={async () => { if (await ask(`Delete ${deletable.length} lead${deletable.length === 1 ? '' : 's'}? This cannot be undone from here.`)) void bulk('deleted', deletable, (l) => del(`/leads/${l.id}`)); }}>
          <Icon name="trash" size={15} /> Delete{deletable.length && deletable.length < chosen.length ? ` (${deletable.length})` : ''}</Button>}
        <button className="linkish" onClick={() => setSel(new Set())}>Clear selection</button>
      </div>}
      <ListTable rows={items} cols={cols} defs={defs} visible={visible} save={save} selected={sel} setSelected={setSel} loading={loading} busyId={going}
        actions={(l) => <><IconAction icon="eye" label={`View ${l.title}`} onClick={() => setOpenId(l.id)} />{can('leads:update') && !l.convertedDealId && <IconAction icon="pencil" label={`Edit ${l.title}`} disabled={!!going} onClick={() => void edit(l)} />}
          {canDeleteLead(l) && <IconAction danger icon="trash" label={`Delete ${l.title}`} disabled={!!going} onClick={() => void remove(l)} />}</>} />
      {!loading && items.length === 0 && <Empty>{archived ? 'No archived leads.' : 'Your leads inbox is empty. Add a lead to get started.'}</Empty>}
      <Pager {...list.pager} />
      {editing && <LeadForm lead={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {form && <LeadForm onClose={() => setForm(false)} onSaved={() => { setForm(false); void load(); }} />}
      {openId && (() => { const i = items.findIndex((x) => x.id === openId); return <LeadDrawer id={openId} onClose={() => setOpenId(null)} onChanged={() => void load()}
        onPrev={i > 0 ? () => setOpenId(items[i - 1]!.id) : undefined} onNext={i >= 0 && i < items.length - 1 ? () => setOpenId(items[i + 1]!.id) : undefined} />; })()}
    </SubLayout>
  );
}
