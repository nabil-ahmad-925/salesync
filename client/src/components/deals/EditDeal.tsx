'use client';
import { useState } from 'react';
import { patch } from '@/lib/api/client';
import { currencyOptions } from '@/lib/currency';
import { Button, ErrorBox, Field, Modal, useAction } from '@/components/ui';
import { useRef_, type PipelineFull } from '@/components/Ref';
import type { Contact } from '@shared/types/contact';
import type { Deal } from '@shared/types/deal';
import type { Organization } from '@shared/types/organization';

export type DealFull = Deal & { contact: Contact | null; organization: Organization | null; participants: Contact[]; owner: { id: string; name: string } | null; originLead: { id: string; title: string } | null; pipeline: PipelineFull | null };

export function EditDealModal({ deal, onClose, onSaved }: { deal: DealFull; onClose: () => void; onSaved: () => void }) {
  const ref = useRef_(); const a = useAction();
  const [f, setF] = useState({ title: deal.title, amount: String(deal.value.amount), currency: deal.value.currency, expectedCloseDate: deal.expectedCloseDate ?? '', ownerId: deal.ownerId, sourceChannelId: deal.sourceChannelId ?? '', labelIds: deal.labelIds, probability: deal.probability === null ? '' : String(deal.probability) });
  return (
    <Modal title="Edit deal" onClose={onClose}>
      <ErrorBox error={a.error} />
      <Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="row"><Field label="Value"><input type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field><Field label="Currency"><select aria-label="Currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{currencyOptions(f.currency).map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select></Field></div>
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
