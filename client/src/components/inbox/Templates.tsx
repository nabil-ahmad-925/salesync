'use client';
import { useState } from 'react';
import { ask, notify } from '@/lib/feedback';
import { del, get, patch, post, type Page } from '@/lib/api/client';
import { useDebounced } from '@/lib/hooks';
import { usePages } from '@/lib/paging';
import { Button, Empty, ErrorBox, Field, IconAction, Modal, RowActions, SkeletonRows, Updating, dateOnly, useAction } from '@/components/ui';
import { SubLayout, useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { useRef_ } from '@/components/Ref';
import { MailNav } from './MailNav';
import { plainText, toHtml, toText } from './util';
import type { EmailTemplate } from '@shared/types/email';

type Show = 'all' | 'mine' | 'shared';
const SHOW: [Show, string][] = [['all', 'All'], ['mine', 'Mine'], ['shared', 'Shared']];

export function Templates() {
  const { me } = useMe(); const { users } = useRef_(); const a = useAction();
  const [q, setQ] = useState(''); const needle = useDebounced(q).trim(); const [show, setShow] = useState<Show>('all'); const [going, setGoing] = useState<string | null>(null);
  const [form, setForm] = useState<EmailTemplate | 'new' | null>(null); const [viewing, setViewing] = useState<EmailTemplate | null>(null);
  const list = usePages<EmailTemplate>((cursor, limit) => get<Page<EmailTemplate>>('/email-templates', { limit, cursor, show, q: needle || undefined }), [show, needle]);
  const { items, loading, error, reload: load } = list; const filtered = !!needle || show !== 'all';

  const mine = (t: EmailTemplate) => t.ownerId === me.user.id;
  const remove = async (t: EmailTemplate) => {
    if (!await ask(`Delete template “${t.name}”?`)) return;
    setGoing(t.id);
    await a.run(async () => { await del(`/email-templates/${t.id}`); notify('The template was deleted.'); await load(); });
    setGoing(null);
  };

  return (
    <SubLayout nav={<MailNav on="templates" />}>
      <div className="bar">
        <Button variant="primary" onClick={() => setForm('new')}><Icon name="plus" size={16} /> Template</Button>
        <input type="search" className="mailsearch" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or subject" aria-label="Search templates" />
        <div className="seg textseg" role="group" aria-label="Show">{SHOW.map(([v, l]) => <button key={v} className={show === v ? 'on' : ''} aria-pressed={show === v} onClick={() => setShow(v)}>{l}</button>)}</div>
        <div className="grow" />
        <span className="count"><b>{loading && !items.length ? '–' : list.seen}{list.more ? '+' : ''} template{list.seen === 1 && !list.more ? '' : 's'}</b></span>
      </div>
      <ErrorBox error={error ?? a.error} />
      {!items.length && loading ? <SkeletonRows rows={6} /> : !items.length ? error ? null : filtered ? <Empty>No templates match.</Empty> : <Empty>No templates yet. Save an email you send often, then insert it from New email.<div style={{ marginTop: 14 }}><Button variant="primary" onClick={() => setForm('new')}>Create a template</Button></div></Empty>
        : <Updating on={loading}><div className="tablewrap"><table className="table list cards">
          <thead><tr><th>Name</th><th>Subject</th><th>Who can use it</th><th>Created by</th><th>Last updated</th><th className="rowmenu" /></tr></thead>
          <tbody>{items.map((t) => <tr key={t.id} className={going === t.id ? 'is-busy' : ''} aria-busy={going === t.id}>
            <td data-label="Name"><button className="linkish" onClick={() => (mine(t) ? setForm(t) : setViewing(t))}>{t.name}</button></td>
            <td data-label="Subject" title={t.subject}>{t.subject || '–'}</td>
            <td data-label="Who can use it"><span className="chip">{t.isShared ? 'Whole team' : 'Only me'}</span></td>
            <td data-label="Created by">{mine(t) ? 'You' : users.find((u) => u.id === t.ownerId)?.name ?? 'A teammate'}</td>
            <td data-label="Last updated">{dateOnly(t.updatedAt)}</td>
            <td className="rowmenu"><RowActions>
              <IconAction icon="eye" label={`View ${t.name}`} onClick={() => setViewing(t)} />
              {mine(t) && <IconAction icon="pencil" label={`Edit ${t.name}`} disabled={!!going} onClick={() => setForm(t)} />}
              {mine(t) && <IconAction danger icon="trash" label={`Delete ${t.name}`} busy={going === t.id} disabled={!!going} onClick={() => void remove(t)} />}
            </RowActions></td>
          </tr>)}</tbody>
        </table></div></Updating>}
      <Pager {...list.pager} />
      {form && <TemplateForm template={form === 'new' ? null : form} onClose={() => setForm(null)} onSaved={() => { setForm(null); void load(); }} />}
      {viewing && <Modal title={viewing.name} onClose={() => setViewing(null)} wide>
        <Field label="Subject"><div>{viewing.subject || '–'}</div></Field>
        <Field label="Message"><div className="tplview">{plainText(viewing.bodyHtml) || '–'}</div></Field>
        <div className="actions"><div className="grow" /><Button onClick={() => setViewing(null)}>Close</Button>{mine(viewing) && <Button variant="primary" onClick={() => { setForm(viewing); setViewing(null); }}>Edit</Button>}</div>
      </Modal>}
    </SubLayout>
  );
}

function TemplateForm({ template, onClose, onSaved }: { template: EmailTemplate | null; onClose: () => void; onSaved: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ name: template?.name ?? '', subject: template?.subject ?? '', body: toText(template?.bodyHtml ?? ''), isShared: template?.isShared ?? true });
  const save = () => a.run(async () => {
    const input = { name: f.name.trim(), subject: f.subject, bodyHtml: toHtml(f.body), isShared: f.isShared };
    if (template) await patch(`/email-templates/${template.id}`, input); else await post('/email-templates', input);
    notify(template ? 'The template was saved.' : 'The template was created.'); onSaved();
  });
  return (
    <Modal title={template ? 'Edit template' : 'New template'} onClose={onClose} wide><ErrorBox error={a.error} />
      <Field label="Name"><input value={f.name} maxLength={200} autoFocus onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Subject"><input value={f.subject} maxLength={998} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
      <Field label="Message"><textarea rows={10} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
      <label className="tplshare"><input type="checkbox" checked={f.isShared} onChange={(e) => setF({ ...f, isShared: e.target.checked })} /> Share with the team</label>
      <div className="actions"><div className="grow" /><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={a.busy} disabled={!f.name.trim()} onClick={save}>{template ? 'Save changes' : 'Create template'}</Button></div>
    </Modal>
  );
}
