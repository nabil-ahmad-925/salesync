'use client';
import { ask } from '@/lib/feedback';
import { useState } from 'react';
import { ApiError, get, patch, post, put, type Page } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { Avatar, Badge, Button, Empty, ErrorBox, Field, Loading, Modal, Saving, dateTime, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { Icon, type IconName } from '@/components/icons';
import { Pager } from '@/components/Pager';
import { useSlices } from '@/lib/paging';
import { RoleForm } from '@/components/RolesSettings';
import type { User } from '@shared/types/user';
import type { Role } from '@shared/types/role';
import type { AdminInviteStatus } from '@shared/types/tenant';

type Member = User & { inviteStatus: AdminInviteStatus };
type Status = 'active' | 'invited' | 'deactivated' | 'unknown';
const statusOf = (m: Member): Status => (!m.isActive ? 'deactivated' : m.inviteStatus === 'invited' ? 'invited' : m.inviteStatus === 'active' ? 'active' : 'unknown');
const STATUS: Record<Status, [string, string, string]> = {
  active: ['Active', '#1f8a3c', 'Has signed in and chosen their own password'],
  invited: ['Invited', '#b45309', 'Has the invite email but has not signed in yet'],
  deactivated: ['Deactivated', '#6b7280', 'Cannot sign in. Reactivate to give access back'],
  unknown: ['No sign-in', '#6b7280', 'No matching sign-in account was found'],
};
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

export function TeamSettings() {
  const { me, can, isPlatformAdmin } = useMe();
  const members = useFetch(allMembers, []);
  const roles = useFetch(() => get<{ items: Role[] }>('/roles').then((r) => r.items), []);
  const [inviting, setInviting] = useState(false);
  const [newRole, setNewRole] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [filter, setFilter] = useState<Status | 'all'>('all');
  const [q, setQ] = useState('');
  const act = useAction(); const [busyId, setBusyId] = useState<string | null>(null);

  if (isPlatformAdmin) return <Empty>As the Salesync platform admin you manage companies, not a team. Each company&apos;s admin invites their own people.</Empty>;
  if (!can('users:read') || (members.error instanceof ApiError && members.error.status === 403)) return <Empty>Only your company&apos;s admins can see and invite the team.</Empty>;

  const roleById = new Map((roles.data ?? []).map((r) => [r.id, r]));
  const all = members.data ?? [];
  const counts = all.reduce<Record<string, number>>((n, m) => { const s = statusOf(m); n[s] = (n[s] ?? 0) + 1; return n; }, {});
  const needle = q.trim().toLowerCase();
  const shown = all.filter((m) => (filter === 'all' || statusOf(m) === filter) && (!needle || m.name.toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle)));
  const { rows: onPage, pager } = useSlices(shown, `${filter}${q}`);
  const done = async (msg: string) => { await members.reload(); setNotice(msg); };
  const change = (m: Member, fn: () => Promise<unknown>) => { setBusyId(m.id); void act.run(fn).finally(() => setBusyId(null)); };

  const changeRole = async (m: Member, roleId: string) => {
    const to = roleById.get(roleId);
    const isAdmin = (r?: Role) => r?.isSystem && r.name === 'admin';
    if ((isAdmin(to) || isAdmin(roleById.get(m.roleId))) && !await ask(isAdmin(to) ? `Make ${m.name} an admin? They will be able to invite people and change roles.` : `Remove admin rights from ${m.name}?`)) return;
    change(m, async () => { await put(`/users/${m.id}/role`, { roleId }); await done(`${m.name} is now ${roleLabel(to)}.`); });
  };
  const setActive = async (m: Member, isActive: boolean) => {
    if (!isActive && !await ask(`Deactivate ${m.name}? They will be signed out and unable to sign in. Their records stay in Salesync.`)) return;
    change(m, async () => { await patch(`/users/${m.id}`, { isActive }); await done(isActive ? `${m.name} can sign in again.` : `${m.name} has been deactivated.`); });
  };
  const resend = (m: Member) => change(m, async () => { await post(`/users/${m.id}/resend-invite`); setNotice(`A new invite email was sent to ${m.email}.`); });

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
        <input type="search" placeholder="Search name or email" aria-label="Search team" value={q} onChange={(e) => setQ(e.target.value)} className="teamsearch" />
      </div>
      {!members.data && !members.error && <Loading />}
      {members.data && shown.length === 0 && <Empty>{all.length === 0 ? 'Nobody here yet. Invite your first teammate.' : 'Nobody matches.'}</Empty>}
      {shown.length > 0 && (
        <div className="tablewrap"><table className="table cards">
          <thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Last signed in</th><th aria-label="Actions" /></tr></thead>
          <tbody>{onPage.map((m) => {
            const self = m.id === me.user.id; const s = statusOf(m); const [label, color, hint] = STATUS[s];
            return (
              <tr key={m.id} className={busyId === m.id ? 'is-busy' : undefined} aria-busy={busyId === m.id} style={m.isActive ? undefined : { opacity: 0.65 }}>
                <td data-label="Name"><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Avatar name={m.name} />
                  <div><b style={{ fontWeight: 600 }}>{m.name}</b>{self && <span className="chip" style={{ marginLeft: 8 }}>You</span>}<div className="muted" style={{ fontSize: 12.5 }}>{m.email}</div></div></div></td>
                <td data-label="Role">{self || !roles.data || !can('users:update')
                  ? <span title={self ? 'You cannot change your own role' : undefined}>{roleLabel(roleById.get(m.roleId))}</span>
                  : <select aria-label={`Role for ${m.name}`} value={m.roleId} disabled={act.busy} onChange={(e) => void changeRole(m, e.target.value)}>
                      {!roleById.has(m.roleId) && <option value={m.roleId}>Unknown role</option>}
                      {roles.data.map((r) => <option key={r.id} value={r.id}>{roleLabel(r)}</option>)}
                    </select>}</td>
                <td data-label="Status" title={hint}><Badge color={color}>{label}</Badge></td>
                <td data-label="Last signed in" style={{ whiteSpace: 'nowrap' }}>{m.lastLoginAt ? dateTime(m.lastLoginAt) : <span className="muted">Never</span>}</td>
                <td className="rowmenu" style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>{busyId === m.id && <><Saving on />{' '}</>}
                  {s === 'invited' && can('users:create') && <Button small disabled={act.busy} title="Send a new temporary password (the old one expires after 7 days)" onClick={() => resend(m)}><Icon name="mail" size={14} /> Resend invite</Button>}{' '}
                  {!self && can('users:update') && (m.isActive
                    ? <Button small variant="danger" disabled={act.busy} onClick={() => setActive(m, false)}>Deactivate</Button>
                    : <Button small disabled={act.busy} onClick={() => setActive(m, true)}>Reactivate</Button>)}
                </td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
      <Pager {...pager} />
      {newRole && <RoleForm onClose={() => setNewRole(false)} onSaved={(r) => { setNewRole(false); setNotice(`The ${r.name} role is ready. Choose it for someone in the Role column.`); void roles.reload(); }} />}
      {inviting && roles.data && <InvitePerson roles={roles.data} onRoleAdded={() => void roles.reload()} onClose={() => setInviting(false)}
        onInvited={(u) => { setInviting(false); void done(`We emailed ${u.email} a temporary password. ${u.name} will choose their own when they first sign in.`); }} />}
    </>
  );
}

const ROLE_ICON: Record<string, IconName> = { rep: 'contact', manager: 'team', viewer: 'eye', admin: 'lock' };

function InvitePerson({ roles, onRoleAdded, onClose, onInvited }: { roles: Role[]; onRoleAdded: () => void; onClose: () => void; onInvited: (u: User) => void }) {
  const a = useAction(); const { can } = useMe(); const [newRole, setNewRole] = useState(false);
  const order = ['rep', 'manager', 'viewer', 'admin'];
  const sorted = [...roles].sort((x, y) => (x.isSystem ? order.indexOf(x.name) : 99) - (y.isSystem ? order.indexOf(y.name) : 99) || x.name.localeCompare(y.name));
  const [f, setF] = useState({ name: '', email: '', roleId: sorted[0]?.id ?? '' });
  const email = f.email.trim().toLowerCase();
  const problem = !f.name.trim() ? 'Enter their full name.' : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? 'Enter a valid email address.' : !f.roleId ? 'Choose a role.' : null;
  return (
    <Modal title="Invite a person" onClose={onClose}>
      <ErrorBox error={a.error} />
      <div className="row two">
        <Field label="Full name"><input value={f.name} maxLength={200} placeholder="Sara Malik" autoComplete="off" onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Work email"><input type="email" value={f.email} maxLength={254} placeholder="sara@company.com" autoComplete="off" onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      </div>
      <div className="rolehead"><span id="invite-role">What can they do?</span>{can('roles:create') && <button type="button" className="linkish" onClick={() => setNewRole(true)}><Icon name="plus" size={14} /> Create custom role</button>}</div>
      <div className="rolecards" role="radiogroup" aria-labelledby="invite-role">
        {sorted.map((r) => (
          <label key={r.id} className={f.roleId === r.id ? 'on' : ''}>
            <input type="radio" name="role" checked={f.roleId === r.id} onChange={() => setF({ ...f, roleId: r.id })} />
            <span className="ic"><Icon name={(r.isSystem && ROLE_ICON[r.name]) || 'tag'} size={18} /></span>
            <span className="tx"><b>{roleLabel(r)}{!r.isSystem && <span className="chip">Custom</span>}</b><span>{r.isSystem ? ROLE_HINT[r.name] ?? '' : r.description || 'A role your company created'}</span></span>
            <span className="ok"><Icon name="check" size={13} /></span>
          </label>))}
      </div>
      <p className="invitenote"><Icon name="mail" size={16} /><span>We email them a temporary password that works for 7 days. They choose their own when they first sign in.</span></p>
      {problem && (f.name || f.email) && <div className="muted" role="status">{problem}</div>}
      <div className="actions"><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={a.busy} disabled={!!problem} onClick={() => void a.run(async () => {
          onInvited(await post<User>('/users', { name: f.name.trim(), email, roleId: f.roleId }));
        })}>Send invite</Button></div>
      {newRole && <RoleForm onClose={() => setNewRole(false)} onSaved={(r) => { setNewRole(false); setF((x) => ({ ...x, roleId: r.id })); onRoleAdded(); }} />}
    </Modal>
  );
}
