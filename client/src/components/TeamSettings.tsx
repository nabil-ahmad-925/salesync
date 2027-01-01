'use client';
import { useState } from 'react';
import { ApiError, get, patch, post, put, type Page } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { Avatar, Badge, Button, Empty, ErrorBox, Field, Loading, Modal, dateTime, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import { RoleForm } from '@/components/RolesSettings';
import type { User } from '@shared/types/user';
import type { Role } from '@shared/types/role';
import type { AdminInviteStatus } from '@shared/types/tenant';

/*
 * Settings → Team: a company admin invites their own people (managers, sales reps, viewers) and manages them.
 * Everyone here belongs to the admin's own company; the server never shows or touches anyone else's.
 */
type Member = User & { inviteStatus: AdminInviteStatus };
type Status = 'active' | 'invited' | 'deactivated' | 'unknown';
const statusOf = (m: Member): Status => (!m.isActive ? 'deactivated' : m.inviteStatus === 'invited' ? 'invited' : m.inviteStatus === 'active' ? 'active' : 'unknown');
const STATUS: Record<Status, [string, string, string]> = {
  active: ['Active', '#1f8a3c', 'Has signed in and chosen their own password'],
  invited: ['Invited', '#b45309', 'Has the invite email but has not signed in yet'],
  deactivated: ['Deactivated', '#6b7280', 'Cannot sign in. Reactivate to give access back'],
  unknown: ['No sign-in', '#6b7280', 'No matching sign-in account was found'],
};
// What each built-in role can do, in plain words. Custom roles show their name only.
const ROLE_HINT: Record<string, string> = {
  admin: 'Everything, including inviting people and changing roles',
  manager: 'All records and settings, but not people or roles',
  rep: 'Works their own records; sees the rest',
  viewer: 'Can see everything, change nothing',
};
const roleLabel = (r?: Role) => (r ? r.name.charAt(0).toUpperCase() + r.name.slice(1) : 'Unknown role');

async function allMembers(): Promise<Member[]> {
  const out: Member[] = [];
  let cursor: string | undefined;
  do {
    const page = await get<Page<Member>>('/users', { limit: 100, cursor });
    out.push(...page.items); cursor = page.nextCursor;
  } while (cursor);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The Team tab in Settings. Settings only shows it to a company's admins, never to the platform admin. */
export function TeamSettings() {
  const { me, can, isPlatformAdmin } = useMe();
  const members = useFetch(allMembers, []);
  const roles = useFetch(() => get<{ items: Role[] }>('/roles').then((r) => r.items), []);
  const [inviting, setInviting] = useState(false);
  const [newRole, setNewRole] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [filter, setFilter] = useState<Status | 'all'>('all');
  const [q, setQ] = useState('');
  const act = useAction();

  if (isPlatformAdmin) return <Empty>As the Salesync platform admin you manage companies, not a team. Each company&apos;s admin invites their own people.</Empty>;
  if (!can('users:read') || (members.error instanceof ApiError && members.error.status === 403)) return <Empty>Only your company&apos;s admins can see and invite the team.</Empty>;

  const roleById = new Map((roles.data ?? []).map((r) => [r.id, r]));
  const all = members.data ?? [];
  const counts = all.reduce<Record<string, number>>((n, m) => { const s = statusOf(m); n[s] = (n[s] ?? 0) + 1; return n; }, {});
  const needle = q.trim().toLowerCase();
  const shown = all.filter((m) => (filter === 'all' || statusOf(m) === filter) && (!needle || m.name.toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle)));
  const done = (msg: string) => { setNotice(msg); void members.reload(); };

  const changeRole = (m: Member, roleId: string) => {
    const to = roleById.get(roleId);
    const isAdmin = (r?: Role) => r?.isSystem && r.name === 'admin';
    if ((isAdmin(to) || isAdmin(roleById.get(m.roleId))) && !confirm(isAdmin(to) ? `Make ${m.name} an admin? They will be able to invite people and change roles.` : `Remove admin rights from ${m.name}?`)) return;
    void act.run(async () => { await put(`/users/${m.id}/role`, { roleId }); done(`${m.name} is now ${roleLabel(to)}.`); });
  };
  const setActive = (m: Member, isActive: boolean) => {
    if (!isActive && !confirm(`Deactivate ${m.name}? They will be signed out and unable to sign in. Their records stay in Salesync.`)) return;
    void act.run(async () => { await patch(`/users/${m.id}`, { isActive }); done(isActive ? `${m.name} can sign in again.` : `${m.name} has been deactivated.`); });
  };
  const resend = (m: Member) => void act.run(async () => { await post(`/users/${m.id}/resend-invite`); setNotice(`A new invite email was sent to ${m.email}.`); });

  const tabs: [Status | 'all', string][] = [['all', 'All'], ['active', 'Active'], ['invited', 'Invited'], ['deactivated', 'Deactivated']];
  return (
    <>
      <div className="bar">
        <span className="muted">People in your company. Invited people get an email with a temporary password.</span>
        <div className="grow" />
        {can('roles:create') && <Button onClick={() => { setNotice(undefined); setNewRole(true); }}><Icon name="plus" size={16} /> Custom role</Button>}
        {can('users:create') && <Button variant="primary" disabled={!roles.data} onClick={() => { setNotice(undefined); setInviting(true); }}><Icon name="plus" size={16} /> Invite person</Button>}
      </div>
      {notice && <div className="notice" role="status"><Icon name="check" size={17} /><span>{notice}</span><button className="linkish" onClick={() => setNotice(undefined)}>Dismiss</button></div>}
      <ErrorBox error={members.error} /><ErrorBox error={roles.error} /><ErrorBox error={act.error} />
      <div className="bar" style={{ gap: 6 }}>
        {tabs.map(([id, label]) => (
          <button key={id} className={`btn ${filter === id ? 'primary' : ''}`} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}{members.data && <span className="muted" style={{ marginLeft: 6, color: filter === id ? 'inherit' : undefined }}>{id === 'all' ? all.length : counts[id] ?? 0}</span>}
          </button>))}
        <div className="grow" />
        <input type="search" placeholder="Search name or email" aria-label="Search team" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 240 }} />
      </div>
      {!members.data && !members.error && <Loading />}
      {members.data && shown.length === 0 && <Empty>{all.length === 0 ? 'Nobody here yet. Invite your first teammate.' : 'Nobody matches.'}</Empty>}
      {shown.length > 0 && (
        <table className="table">
          <thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Last signed in</th><th aria-label="Actions" /></tr></thead>
          <tbody>{shown.map((m) => {
            const self = m.id === me.user.id; const s = statusOf(m); const [label, color, hint] = STATUS[s];
            return (
              <tr key={m.id} style={m.isActive ? undefined : { opacity: 0.65 }}>
                <td><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Avatar name={m.name} />
                  <div><b style={{ fontWeight: 600 }}>{m.name}</b>{self && <span className="chip" style={{ marginLeft: 8 }}>You</span>}<div className="muted" style={{ fontSize: 12.5 }}>{m.email}</div></div></div></td>
                <td>{self || !roles.data || !can('users:update')
                  ? <span title={self ? 'You cannot change your own role' : undefined}>{roleLabel(roleById.get(m.roleId))}</span>
                  : <select aria-label={`Role for ${m.name}`} value={m.roleId} disabled={act.busy} onChange={(e) => changeRole(m, e.target.value)}>
                      {!roleById.has(m.roleId) && <option value={m.roleId}>Unknown role</option>}
                      {roles.data.map((r) => <option key={r.id} value={r.id}>{roleLabel(r)}</option>)}
                    </select>}</td>
                <td title={hint}><Badge color={color}>{label}</Badge></td>
                <td style={{ whiteSpace: 'nowrap' }}>{m.lastLoginAt ? dateTime(m.lastLoginAt) : <span className="muted">Never</span>}</td>
                <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {s === 'invited' && can('users:create') && <Button small disabled={act.busy} title="Send a new temporary password (the old one expires after 7 days)" onClick={() => resend(m)}><Icon name="mail" size={14} /> Resend invite</Button>}{' '}
                  {!self && can('users:update') && (m.isActive
                    ? <Button small variant="danger" disabled={act.busy} onClick={() => setActive(m, false)}>Deactivate</Button>
                    : <Button small disabled={act.busy} onClick={() => setActive(m, true)}>Reactivate</Button>)}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
      {newRole && <RoleForm onClose={() => setNewRole(false)} onSaved={(r) => { setNewRole(false); setNotice(`The ${r.name} role is ready. Choose it for someone in the Role column.`); void roles.reload(); }} />}
      {inviting && roles.data && <InvitePerson roles={roles.data} onRoleAdded={() => void roles.reload()} onClose={() => setInviting(false)}
        onInvited={(u) => { setInviting(false); done(`We emailed ${u.email} a temporary password. ${u.name} will choose their own when they first sign in.`); }} />}
    </>
  );
}

function InvitePerson({ roles, onRoleAdded, onClose, onInvited }: { roles: Role[]; onRoleAdded: () => void; onClose: () => void; onInvited: (u: User) => void }) {
  const a = useAction(); const { can } = useMe(); const [newRole, setNewRole] = useState(false);
  // Built-in roles first, in order of access; custom roles after.
  const order = ['rep', 'manager', 'viewer', 'admin'];
  const sorted = [...roles].sort((x, y) => (x.isSystem ? order.indexOf(x.name) : 99) - (y.isSystem ? order.indexOf(y.name) : 99) || x.name.localeCompare(y.name));
  const [f, setF] = useState({ name: '', email: '', roleId: sorted[0]?.id ?? '' });
  const email = f.email.trim().toLowerCase();
  const problem = !f.name.trim() ? 'Enter their full name.' : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? 'Enter a valid email address.' : !f.roleId ? 'Choose a role.' : null;
  return (
    <Modal title="Invite a person" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>They get an email with a temporary password and choose their own when they first sign in. The temporary password works for 7 days; you can resend it from this list.</p>
      <ErrorBox error={a.error} />
      <div className="row">
        <Field label="Full name"><input value={f.name} maxLength={200} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Work email"><input type="email" value={f.email} maxLength={254} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      </div>
      <Field label="Role">
        <div role="radiogroup" aria-label="Role" style={{ display: 'grid', gap: 6 }}>
          {sorted.map((r) => (
            <label key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', border: '1px solid var(--line)', borderRadius: 8, padding: '8px 10px', cursor: 'pointer', background: f.roleId === r.id ? 'var(--sel)' : '#fff' }}>
              <input type="radio" name="role" checked={f.roleId === r.id} onChange={() => setF({ ...f, roleId: r.id })} style={{ marginTop: 3 }} />
              <span><b style={{ fontWeight: 600 }}>{roleLabel(r)}</b><span className="muted" style={{ display: 'block', fontSize: 12.5 }}>{r.isSystem ? ROLE_HINT[r.name] ?? '' : r.description || 'Custom role'}</span></span>
            </label>))}
          {can('roles:create') && <button type="button" className="linkish" style={{ justifySelf: 'start' }} onClick={() => setNewRole(true)}><Icon name="plus" size={14} /> Create custom role</button>}
        </div>
      </Field>
      {problem && (f.name || f.email) && <div className="muted" role="status" style={{ marginBottom: 8 }}>{problem}</div>}
      <div className="actions"><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={a.busy} disabled={!!problem} onClick={() => void a.run(async () => {
          onInvited(await post<User>('/users', { name: f.name.trim(), email, roleId: f.roleId }));
        })}>Send invite</Button></div>
      {newRole && <RoleForm onClose={() => setNewRole(false)} onSaved={(r) => { setNewRole(false); setF((x) => ({ ...x, roleId: r.id })); onRoleAdded(); }} />}
    </Modal>
  );
}
