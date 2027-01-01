'use client';
import { ask, notify } from '@/lib/feedback';
import { useEffect, useState } from 'react';
import { get, post, put, type Page } from '@/lib/api/client';
import { Button, DetailLink, Empty, ErrorBox, Loading, Modal, dateTime, Updating, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import type { Contact } from '@shared/types/contact';
import type { Organization } from '@shared/types/organization';

type Kind = 'contact' | 'organization';
type Item = Contact & Organization;
interface Group { items: Item[]; matchedRuleIds: string[] }
interface Preview extends Page<Group> { configured: boolean; scanned: number; truncated: boolean }
interface Rule { id: string; conditions: { field: string }[] }
interface RuleSet { skipEmptyFields: boolean; rules: Rule[] }
const PLURAL: Record<Kind, string> = { contact: 'contacts', organization: 'organizations' };

export function MergeDuplicates() {
  const { can } = useMe(); const a = useAction();
  const [kind, setKind] = useState<Kind>(can('contacts:read') ? 'contact' : 'organization'); const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<RuleSet | null>(null);
  const open = (k: Kind) => { setDraft(null); setKind(k); };
  return (
    <>
      <div className="bar"><div className="grow" />
        {can('settings:read') && <Button onClick={() => setEditing(true)}>Edit matching rules</Button>}</div>
      <div className="tabs" role="tablist">{([['contact', 'People'], ['organization', 'Organizations']] as const).filter(([k]) => can(k === 'contact' ? 'contacts:read' : 'organizations:read')).map(([k, l]) =>
        <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''} onClick={() => open(k)}>{l}</button>)}</div>
      {draft && <div className="bar bulk"><span>Previewing rules that are not saved yet.</span><div className="grow" />
        <Button small onClick={() => setDraft(null)}>Discard</Button>
        {can('settings:update') && <Button small variant="primary" busy={a.busy} onClick={() => a.run(async () => { await put(`/duplicate-rules?entityType=${kind}`, draft); setDraft(null); })}>Save rules</Button>}</div>}
      <ErrorBox error={a.error} />
      <Groups key={`${kind}${draft ? JSON.stringify(draft) : ''}`} kind={kind} draft={draft} onRules={() => setEditing(true)} />
      {editing && <Rules kind={kind} draft={draft} onClose={() => setEditing(false)} onPreview={(k, r) => { setKind(k); setDraft(r); setEditing(false); }} />}
    </>
  );
}

function Groups({ kind, draft, onRules }: { kind: Kind; draft: RuleSet | null; onRules: () => void }) {
  const { can } = useMe(); const a = useAction(); const [keep, setKeep] = useState<Record<string, string>>({}); const [merging, setMerging] = useState<string | null>(null);
  const list = usePages<Group, Preview>((cursor, limit) => (draft ? post<Preview>(`/duplicate-rules/preview?${new URLSearchParams({ entityType: kind, limit: String(limit), ...(cursor ? { cursor } : {}) })}`, draft)
    : get<Preview>(`/${PLURAL[kind]}/duplicates/preview`, { cursor, limit })), []);
  const { last: data, error, loading } = list;
  const merge = async (g: Group, target: string) => {
    if (!await ask('Merge these records? This cannot be undone.')) return;
    setMerging(target);
    await a.run(async () => {
      for (const p of g.items) if (p.id !== target) await post('/contacts/merge', { targetId: target, sourceId: p.id });
      notify('The records were merged.'); setKeep({});
      await list.reload();
    });
    setMerging(null);
  };
  return (
    <>
      <ErrorBox error={error ?? a.error} />
      {!data && !error && <Loading label="Looking for duplicates…" />}
      {data && !data.configured && <Empty>No matching rules are set for {kind === 'contact' ? 'people' : 'organizations'}.{can('settings:read') && <div><Button variant="primary" onClick={onRules}>Add a rule</Button></div>}</Empty>}
      {data?.configured && list.items.length === 0 && <Empty>No duplicates found in {data.scanned} {data.scanned === 1 ? 'record' : 'records'}.</Empty>}
      {data?.truncated && <p className="muted">Only the first {data.scanned} records were checked.</p>}
      {kind === 'organization' && !!data?.items.length && <p className="muted">Organizations cannot be merged yet. Open one to edit or delete it.</p>}
      <Updating on={loading && !!data}>{list.items.map((g) => {
        const id = g.items[0]!.id; const target = keep[id] ?? g.items[0]!.id; const mergeable = kind === 'contact' && can('contacts:update');
        return <div className="card" key={g.items.map((p) => p.id).join()} style={{ marginBottom: 10 }}>
          <div className="tablewrap"><table className="table cards"><thead><tr>{mergeable && <th className="chk">Keep</th>}<th>Name</th>
            {kind === 'contact' ? <><th>Email</th><th>Phone</th></> : <><th>Address</th><th>Website</th></>}<th className="num">Open deals</th><th className="num">Activities</th><th>Created</th></tr></thead>
            <tbody>{g.items.map((p) => <tr key={p.id}>
              {mergeable && <td className="chk"><input type="radio" name={`keep${id}`} checked={target === p.id} onChange={() => setKeep({ ...keep, [id]: p.id })} aria-label={`Keep ${p.name}`} /></td>}
              <td data-label="Name"><DetailLink kind={kind === 'contact' ? 'contacts' : 'organizations'} id={p.id}>{p.name}</DetailLink></td>
              {kind === 'contact' ? <><td data-label="Email">{p.emails[0]?.value}</td><td data-label="Phone">{p.phones[0]?.value}</td></> : <><td data-label="Address">{p.address?.formatted}</td><td data-label="Website">{p.website}</td></>}
              <td data-label="Open deals" className="num">{p.openDealsCount}</td><td data-label="Activities" className="num">{p.totalActivities}</td><td data-label="Created">{dateTime(p.createdAt)}</td></tr>)}</tbody></table></div>
          {mergeable && <div className="actions"><Button variant="primary" busy={merging === target} disabled={a.busy} onClick={() => void merge(g, target)}>Merge into selected</Button></div>}
        </div>;
      })}</Updating>
      <Pager {...list.pager} />
    </>
  );
}

function Rules({ kind, draft, onClose, onPreview }: { kind: Kind; draft: RuleSet | null; onClose: () => void; onPreview: (kind: Kind, rules: RuleSet) => void }) {
  const [tab, setTab] = useState(kind); const [fields, setFields] = useState<{ key: string; label: string }[]>([]); const [set, setSet] = useState<RuleSet | null>(null); const [error, setError] = useState<unknown>();
  useEffect(() => {
    let live = true; setSet(null);
    Promise.all([get<{ items: { key: string; label: string }[] }>('/duplicate-rules/fields', { entityType: tab }), get<RuleSet>('/duplicate-rules', { entityType: tab })])
      .then(([f, r]) => { if (!live) return; setFields(f.items); setSet(draft && tab === kind ? draft : { skipEmptyFields: r.skipEmptyFields, rules: r.rules ?? [] }); setError(undefined); }).catch((e) => live && setError(e));
    return () => { live = false; };
  }, [tab]);
  const rules = (next: Rule[]) => setSet({ ...set!, rules: next });
  const unused = (r: Rule) => fields.filter((f) => !r.conditions.some((c) => c.field === f.key));
  return (
    <Modal title="Edit matching rules" onClose={onClose} wide>
      <div className="bar"><div className="tabs" role="tablist" style={{ margin: 0 }}>{([['contact', 'Person'], ['organization', 'Organization']] as const).map(([k, l]) =>
        <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div><div className="grow" />
        {set && <label className="skipf"><button type="button" role="switch" aria-checked={set.skipEmptyFields} aria-label="Skip empty fields" className={`switch ${set.skipEmptyFields ? 'on' : ''}`} onClick={() => setSet({ ...set, skipEmptyFields: !set.skipEmptyFields })} /> Skip empty fields</label>}</div>
      <ErrorBox error={error} />
      {!set && !error && <Loading small label="Loading the rules…" />}
      <p><b>Match ANY of these conditions</b></p>
      {set?.rules.map((r, i) => <div key={r.id}>
        {i > 0 && <div className="orline"><span>OR</span></div>}
        <div className="rulebox">
          {r.conditions.map((c, j) => <span key={c.field} className="cond">
            {j > 0 && <span className="chip">AND</span>}
            <select aria-label={`Rule ${i + 1} field ${j + 1}`} value={c.field} onChange={(e) => rules(set.rules.map((x) => (x.id === r.id ? { ...x, conditions: x.conditions.map((y, n) => (n === j ? { field: e.target.value } : y)) } : x)))}>
              {fields.filter((f) => f.key === c.field || unused(r).includes(f)).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select>
            {r.conditions.length > 1 && <button className="tbtn" aria-label="Remove field" onClick={() => rules(set.rules.map((x) => (x.id === r.id ? { ...x, conditions: x.conditions.filter((_, n) => n !== j) } : x)))}><Icon name="x" size={13} /></button>}
          </span>)}
          {unused(r).length > 0 && r.conditions.length < 10 && <button className="tbtn" aria-label={`Add field to rule ${i + 1}`} onClick={() => rules(set.rules.map((x) => (x.id === r.id ? { ...x, conditions: [...x.conditions, { field: unused(r)[0]!.key }] } : x)))}><Icon name="plus" size={15} /></button>}
          <div style={{ flex: 1 }} />
          <button className="tbtn" aria-label={`Delete rule ${i + 1}`} onClick={() => rules(set.rules.filter((x) => x.id !== r.id))}><Icon name="trash" size={15} /></button>
        </div>
      </div>)}
      {set && set.rules.length < 20 && fields.length > 0 && <button className="linkish addline" onClick={() => rules([...set.rules, { id: `rule-${Date.now()}`, conditions: [{ field: fields[0]!.key }] }])}><Icon name="plus" size={15} /> Rule</button>}
      <div className="actions"><Button onClick={onClose}>Close</Button><Button variant="primary" disabled={!set?.rules.length} onClick={() => onPreview(tab, set!)}>Preview</Button></div>
    </Modal>
  );
}
