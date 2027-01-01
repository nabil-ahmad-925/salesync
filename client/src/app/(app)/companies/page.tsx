'use client';
import { useState } from 'react';
import { ApiError, get, post, type Page } from '@/lib/api/client';
import { Badge, Button, Empty, ErrorBox, Field, Loading, Modal, Updating, dateOnly, useAction } from '@/components/ui';
import { useCrumbs } from '@/components/AppShell';
import { RolesSettings } from '@/components/RolesSettings';
import { Icon } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { usePages } from '@/lib/paging';
import type { AdminInviteStatus, Tenant } from '@shared/types/tenant';

type Company = Tenant & { adminStatus: AdminInviteStatus; isPlatform: boolean };

const STATUS: Record<AdminInviteStatus, [string, string, string]> = {
  invited: ['Invited', '#b45309', 'Has the email, has not signed in yet'],
  active: ['Active', '#1f8a3c', 'Signed in and set their own password'],
  disabled: ['Disabled', '#6b7280', 'Their account is turned off'],
  unknown: ['Unknown', '#6b7280', 'No matching sign-in account was found'],
};

export default function Companies() {
  useCrumbs('Companies');
  const list = usePages<Company>((cursor, limit) => get<Page<Company>>('/tenants', { cursor, limit }), []); const { items, loading, error, reload, pager } = list;
  const [creating, setCreating] = useState(false); const [rolesOf, setRolesOf] = useState<Company | null>(null);
  const [notice, setNotice] = useState<string>();
  const resend = useAction(); const [sending, setSending] = useState<string | null>(null);

  if (error instanceof ApiError && error.status === 403) return <Empty>Only the Salesync platform admin can see and create companies.</Empty>;

  return (
    <>
      <div className="bar">
        <span className="muted">Each company has its own separate data. Creating one invites its first admin by email.</span>
        <div className="grow" />
        <Button variant="primary" onClick={() => { setNotice(undefined); setCreating(true); }}><Icon name="plus" size={16} /> New company</Button>
      </div>
      {notice && <div className="notice" role="status"><Icon name="check" size={17} /><span>{notice}</span><button className="linkish" onClick={() => setNotice(undefined)}>Dismiss</button></div>}
      <ErrorBox error={error} />
      <ErrorBox error={resend.error} />
      {loading && items.length === 0 && <Loading />}
      {!loading && !error && items.length === 0 && <Empty>No companies yet. Create the first one to invite its admin.</Empty>}
      {items.length > 0 && (
        <Updating on={loading}><div className="tablewrap"><table className="table cards">
          <thead><tr><th>Company</th><th>First admin</th><th>Admin status</th><th>Created</th><th aria-label="Actions" /></tr></thead>
          <tbody>{items.map((c) => {
            const [label, color, hint] = STATUS[c.adminStatus];
            return (
              <tr key={c.id}>
                <td data-label="Company"><b style={{ fontWeight: 600 }}>{c.name}</b>{c.isPlatform && <span className="chip" style={{ marginLeft: 8 }}>Your company</span>}
                  {c.status === 'provisioning' && <div className="warn" style={{ fontSize: 12.5 }}><Icon name="warning" size={14} /> Setup did not finish. Create it again with a different email, or contact support.</div>}</td>
                <td data-label="First admin">{c.adminName}<div className="muted" style={{ fontSize: 12.5 }}>{c.adminEmail}</div></td>
                <td data-label="Admin status" title={hint}><Badge color={color}>{label}</Badge></td>
                <td data-label="Created" style={{ whiteSpace: 'nowrap' }}>{dateOnly(c.createdAt)}</td>
                <td className="rowmenu" style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>{c.status === 'active' && !c.isPlatform && <Button small onClick={() => setRolesOf(c)}><Icon name="lock" size={14} /> Roles</Button>}{' '}{c.adminStatus === 'invited' && !c.isPlatform && (
                  <Button small busy={resend.busy && sending === c.id} disabled={resend.busy} title="Send a new temporary password (the old one expires after 7 days)"
                    onClick={() => { setSending(c.id); void resend.run(async () => { await post(`/tenants/${c.id}/resend-invite`); setNotice(`A new invite email was sent to ${c.adminEmail}.`); }); }}>
                    <Icon name="mail" size={14} /> Resend invite</Button>)}</td>
              </tr>
            );
          })}</tbody>
        </table></div></Updating>
      )}
      <Pager {...pager} />
      {rolesOf && <Modal title={`${rolesOf.name}: roles`} wide onClose={() => setRolesOf(null)}><RolesSettings company={rolesOf} /></Modal>}
      {creating && <CreateCompany onClose={() => setCreating(false)} onCreated={(c) => { setCreating(false); setNotice(`${c.name} is ready. We emailed ${c.adminEmail} a temporary password; they will choose their own when they first sign in.`); void reload(); }} />}
    </>
  );
}

function CreateCompany({ onClose, onCreated }: { onClose: () => void; onCreated: (c: Company) => void }) {
  const a = useAction();
  const [f, setF] = useState({ companyName: '', adminName: '', adminEmail: '' });
  const email = f.adminEmail.trim().toLowerCase();
  const problem = !f.companyName.trim() ? 'Enter the company name.'
    : f.companyName.trim().length > 120 ? 'The company name can be at most 120 characters.'
    : !f.adminName.trim() ? "Enter the admin's name."
    : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? 'Enter a valid email address.' : null;
  const touched = f.companyName || f.adminName || f.adminEmail;
  return (
    <Modal title="New company" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>This creates a separate workspace with its own roles and pipelines, and invites its first admin. They get an email with a temporary password and choose their own when they first sign in. They can then invite their own team.</p>
      <ErrorBox error={a.error} />
      <Field label="Company name"><input value={f.companyName} maxLength={120} onChange={(e) => setF({ ...f, companyName: e.target.value })} autoFocus /></Field>
      <div className="row">
        <Field label="Admin's full name"><input value={f.adminName} maxLength={120} onChange={(e) => setF({ ...f, adminName: e.target.value })} /></Field>
        <Field label="Admin's work email"><input type="email" value={f.adminEmail} maxLength={254} onChange={(e) => setF({ ...f, adminEmail: e.target.value })} /></Field>
      </div>
      {problem && touched && <div className="muted" role="status" style={{ marginBottom: 8 }}>{problem}</div>}
      <div className="actions"><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={a.busy} disabled={!!problem} onClick={() => void a.run(async () => {
          onCreated(await post<Company>('/tenants', { companyName: f.companyName.trim(), adminName: f.adminName.trim(), adminEmail: email }));
        })}>Create company and send invite</Button></div>
    </Modal>
  );
}
