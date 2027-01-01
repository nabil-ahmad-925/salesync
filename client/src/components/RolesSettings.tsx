'use client';
import { useEffect, useState } from 'react';
import { del, get, patch, post } from '@/lib/api/client';
import { useFetch } from '@/lib/hooks';
import { Button, ErrorBox, Field, Loading, useAction } from '@/components/ui';
import { useMe } from '@/components/AppShell';
import { Icon } from '@/components/icons';
import type { Permission } from '@shared/types/permissions';
import type { Role } from '@shared/types/role';

/*
 * Settings → Roles. Built-in roles are shown with their permissions but cannot be changed. A custom role picks, for each part of
 * Salesync, which operations it allows. The server enforces these; the screens only hide what the role cannot use.
 */
// The same rule as the server's expandPermissions: the app can import only types from there.
function expandPermissions(stored: readonly Permission[]): Set<Permission> {
  const out = new Set<string>(stored);
  for (const p of stored) {
    const [area, op] = p.split(':');
    if (op === 'write') ['create', 'update'].forEach((o) => out.add(`${area}:${o}`));
    if (op === 'manage') ['read', 'create', 'update', 'delete'].forEach((o) => out.add(`${area}:${o}`));
    if (op === 'delete' || op === 'manage') out.add(`${area}:delete_own`);
  }
  return out as Set<Permission>;
}
const OPS = ['create', 'read', 'update', 'delete'] as const;
type Op = (typeof OPS)[number];
const OP_LABEL: Record<Op, string> = { create: 'Create', read: 'Read', update: 'Update', delete: 'Delete' };
const OP_COLOR: Record<Op, string> = { create: '#1f8a3c', read: '#1c5fd3', update: '#c2610c', delete: '#d01c4a' };

interface Sub { label: string; perms: Partial<Record<Op, Permission>>; hint?: string; single?: boolean; adminOnly?: boolean }
const crud = (area: string, ops: readonly Op[] = OPS) => Object.fromEntries(ops.map((o) => [o, `${area}:${o}` as Permission])) as Sub['perms'];
const OWN_ONLY = 'Update covers their own; changing other people’s also needs Delete';

const MODULES: { name: string; subs: Sub[] }[] = [
  { name: 'Deals', subs: [{ label: 'Deals', perms: crud('deals') }, { label: 'Pipelines and stages', perms: { ...crud('pipelines', ['create', 'update', 'delete']), read: 'pipelines:read' } }] },
  { name: 'Leads', subs: [{ label: 'Leads', perms: crud('leads') }] },
  { name: 'Contacts', subs: [{ label: 'People', perms: crud('contacts') }, { label: 'Organizations', perms: crud('organizations') }] },
  { name: 'Activities', subs: [
    { label: 'Activities', perms: crud('activities'), hint: OWN_ONLY },
    { label: 'Calendar sync and meeting scheduler', perms: { read: 'calendar:own' }, single: true },
  ] },
  { name: 'Notes and files', subs: [{ label: 'Notes', perms: crud('notes'), hint: OWN_ONLY }, { label: 'Files', perms: crud('files', ['create', 'read', 'delete']) }] },
  { name: 'Sales Inbox', subs: [{ label: 'Sales Inbox and email', perms: { read: 'inbox:own' }, single: true }] },
  { name: 'Insights', subs: [{ label: 'Insights', perms: { read: 'insights:read' } }] },
  { name: 'Projects', subs: [{ label: 'Projects and tasks', perms: crud('projects') }, { label: 'Stored project passwords', perms: { read: 'projects:credentials' }, single: true }] },
  { name: 'Canvas', subs: [{ label: 'Canvas', perms: crud('canvas') }] },
  { name: 'Settings', subs: [
    { label: 'Channels, labels, statuses and matching rules', perms: crud('settings') },
    { label: 'Team members', perms: crud('users', ['create', 'read', 'update']), hint: 'Create invites people; Update changes roles and deactivates', adminOnly: true },
    { label: 'Roles', perms: crud('roles'), adminOnly: true },
  ] },
];
const permsOf = (s: Sub) => OPS.flatMap((o) => (s.perms[o] ? [s.perms[o]!] : []));
// Managing the team and roles belongs to the built-in admin alone, so custom roles are not offered it (the server refuses it too).
const CUSTOM_MODULES = MODULES.map((m) => ({ ...m, subs: m.subs.filter((s) => !s.adminOnly) }));
const modulesFor = (r?: Pick<Role, 'isSystem'>) => (r?.isSystem ? MODULES : CUSTOM_MODULES);

const COLORS = ['#2f80ed', '#8b5cf6', '#22c55e', '#f97316', '#e11d48', '#14b8a6'];
const BUILT_IN = ['admin', 'manager', 'rep', 'viewer'];
export const roleName = (r: Pick<Role, 'name' | 'isSystem'>) => (r.isSystem ? r.name.charAt(0).toUpperCase() + r.name.slice(1) : r.name);

/** Ticking Create, Update or Delete also ticks Read; unticking Read clears the row. */
function withOp(selected: Set<Permission>, sub: Sub, op: Op, on: boolean): Set<Permission> {
  const next = new Set(selected); const p = sub.perms[op]!;
  if (on) { next.add(p); if (sub.perms.read) next.add(sub.perms.read); }
  else if (op === 'read') permsOf(sub).forEach((x) => next.delete(x));
  else next.delete(p);
  return next;
}

function TriBox({ all, some, disabled, label, onChange }: { all: boolean; some: boolean; disabled: boolean; label: string; onChange: (on: boolean) => void }) {
  return <input type="checkbox" aria-label={label} checked={all} disabled={disabled} ref={(el) => { if (el) el.indeterminate = some && !all; }} onChange={(e) => onChange(e.target.checked)} />;
}

/** Create, view or edit one role. Without `onSaved` it only shows what the role allows. */
export function RoleForm({ role, base = '/roles', onClose, onSaved }: { role?: Role; base?: string; onClose: () => void; onSaved?: (r: Role) => void }) {
  const { can } = useMe(); const a = useAction(); const view = !onSaved;
  const modules = modulesFor(role);
  const [held] = useState(() => expandPermissions(role?.permissions ?? []));
  const [selected, setSelected] = useState(() => new Set(modules.flatMap((m) => m.subs.flatMap(permsOf)).filter((p) => held.has(p))));
  const [name, setName] = useState(role ? roleName(role) : '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [color, setColor] = useState(role?.color ?? COLORS[0]!);
  const [open, setOpen] = useState<string[]>(view || role ? modules.map((m) => m.name) : [modules[0]!.name]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose(); } }; window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true); }, [onClose]);

  // Nobody can grant more than they have themselves.
  const grantable = (p: Permission) => !view && can(p);
  const setMany = (subs: Sub[], on: boolean) => setSelected((cur) => {
    const next = new Set(cur);
    for (const p of subs.flatMap(permsOf)) if (grantable(p)) { if (on) next.add(p); else next.delete(p); }
    return next;
  });
  const tri = (subs: Sub[]) => { const ps = subs.flatMap(permsOf); const n = ps.filter((p) => selected.has(p)).length; return { all: n === ps.length, some: n > 0, disabled: view || !ps.some(grantable) }; };

  const save = () => a.run(async () => {
    const body = { name: name.trim(), description: description.trim(), color, permissions: [...selected] };
    onSaved!(role ? await patch<Role>(`${base}/${role.id}`, body) : await post<Role>(base, body));
  });
  const title = view ? `${name} permissions` : role ? 'Edit role' : 'Create new role';

  return (
    <div className="overlay" onMouseDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal role-modal" role="dialog" aria-label={title}>
        <div className="rm-head">
          <span className="rm-badge"><Icon name="lock" size={18} /></span>
          <div><h2>{title}</h2><div className="muted">{!view ? 'Choose what this role can see and do' : role?.isSystem ? 'Built-in roles cannot be changed' : 'What this role can see and do'}</div></div>
          <button type="button" className="tbtn" style={{ marginLeft: 'auto' }} aria-label="Close" onClick={onClose}><Icon name="x" size={18} /></button>
        </div>
        {!view && <div className="rm-fields">
          <div className="row">
            <Field label="Role name *"><input value={name} maxLength={60} placeholder="e.g. Supervisor" onChange={(e) => setName(e.target.value)} autoFocus /></Field>
            <Field label="Description"><input value={description} maxLength={200} placeholder="Short description…" onChange={(e) => setDescription(e.target.value)} /></Field>
          </div>
          <div className="rm-colors" role="radiogroup" aria-label="Role color"><span>Role color:</span>
            {COLORS.map((c) => <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={`Color ${c}`} className={color === c ? 'on' : ''} style={{ background: c }} onClick={() => setColor(c)} />)}
          </div>
        </div>}
        <div className="rm-body">
          <div className="rm-legend">{OPS.map((o) => <span key={o} style={{ color: OP_COLOR[o], borderColor: OP_COLOR[o] }}>{OP_LABEL[o]}</span>)}<em className="muted">{view ? 'highlighted means allowed' : '— click to toggle per sub-module'}</em></div>
          {modules.map((m) => {
            const shown = open.includes(m.name);
            return (
              <div key={m.name} className="rm-module">
                <div className="rm-mhead">
                  <TriBox label={`All of ${m.name}`} {...tri(m.subs)} onChange={(on) => setMany(m.subs, on)} />
                  <button type="button" aria-expanded={shown} onClick={() => setOpen(shown ? open.filter((x) => x !== m.name) : [...open, m.name])}>
                    {m.name}<Icon name={shown ? 'chevronDown' : 'chevronRight'} size={16} /></button>
                </div>
                {shown && m.subs.map((s) => (
                  <div key={s.label} className="rm-sub">
                    <TriBox label={`All of ${s.label}`} {...tri([s])} onChange={(on) => setMany([s], on)} />
                    <div className="rm-name">{s.label}{s.hint && <small className="muted">{s.hint}</small>}</div>
                    <div className="rm-ops">{OPS.map((o) => {
                      const p = s.perms[o];
                      if (!p) return <span key={o} />;
                      const ownOnly = o === 'delete' && !held.has(p) && held.has(p.replace(/delete$/, 'delete_own') as Permission) && view;
                      const on = selected.has(p) || ownOnly;
                      return <button key={o} type="button" aria-pressed={on} aria-label={`${s.label}: ${s.single ? 'Access' : OP_LABEL[o]}`} disabled={!grantable(p)}
                        className={on ? 'on' : ''} style={on ? { color: OP_COLOR[o], borderColor: OP_COLOR[o] } : undefined}
                        onClick={() => setSelected(withOp(selected, s, o, !selected.has(p)))}>{s.single ? 'Access' : ownOnly ? 'Own only' : OP_LABEL[o]}</button>;
                    })}</div>
                  </div>))}
              </div>
            );
          })}
        </div>
        <ErrorBox error={a.error} />
        <div className="rm-foot">
          <Button onClick={onClose}>{view ? 'Close' : 'Cancel'}</Button>
          {!view && <Button variant="primary" busy={a.busy} disabled={!name.trim() || selected.size === 0} onClick={() => void save()}>{role ? 'Save role' : 'Create role'}</Button>}
        </div>
      </div>
    </div>
  );
}

/** The Roles tab in Settings, or with `company`, that company's roles for the platform admin. */
export function RolesSettings({ company }: { company?: { id: string; name: string } }) {
  const base = company ? `/tenants/${company.id}/roles` : '/roles';
  const { can } = useMe(); const a = useAction();
  const roles = useFetch(() => get<{ items: Role[] }>(base).then((r) => r.items), [base]);
  const [form, setForm] = useState<{ role?: Role; view?: boolean } | null>(null);
  const sorted = [...(roles.data ?? [])].sort((x, y) => (x.isSystem ? BUILT_IN.indexOf(x.name) : 99) - (y.isSystem ? BUILT_IN.indexOf(y.name) : 99) || x.name.localeCompare(y.name));
  const remove = (r: Role) => {
    if (confirm(`Delete the role "${r.name}"?`)) void a.run(async () => { await del(`${base}/${r.id}`); await roles.reload(); });
  };
  const allowed = (r: Role) => {
    const held = expandPermissions(r.permissions);
    return modulesFor(r).filter((m) => m.subs.some((s) => permsOf(s).some((p) => held.has(p)))).map((m) => m.name).join(', ') || 'Nothing';
  };
  return (
    <>
      <div className="bar">
        <span className="muted">{company ? `What each role in ${company.name} can see and do. Its own admins choose who gets each role.` : 'What each role in your company can see and do. Only company admins can change this.'}</span>
        <div className="grow" />
        {can('roles:create') && <Button variant="primary" onClick={() => setForm({})}><Icon name="plus" size={16} /> Create new role</Button>}
      </div>
      <ErrorBox error={roles.error} /><ErrorBox error={a.error} />
      {!roles.data && !roles.error && <Loading />}
      {sorted.length > 0 && <table className="table">
        <thead><tr><th>Role</th><th>Has access to</th><th aria-label="Actions" /></tr></thead>
        <tbody>{sorted.map((r) => (
          <tr key={r.id}>
            <td style={{ whiteSpace: 'nowrap' }}><span className="rm-dot" style={{ background: r.color ?? '#9a9aad' }} /><b style={{ fontWeight: 600 }}>{roleName(r)}</b>
              <span className="chip" style={{ marginLeft: 8 }}>{r.isSystem ? 'Built-in' : 'Custom'}</span>{r.description && <div className="muted" style={{ fontSize: 12.5, whiteSpace: 'normal' }}>{r.description}</div>}</td>
            <td className="muted">{allowed(r)}</td>
            <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
              <Button small onClick={() => setForm({ role: r, view: true })}>View permissions</Button>{' '}
              {!r.isSystem && can('roles:update') && <Button small onClick={() => setForm({ role: r })}>Edit</Button>}{' '}
              {!r.isSystem && can('roles:delete') && <Button small variant="danger" disabled={a.busy} onClick={() => remove(r)}>Delete</Button>}
            </td>
          </tr>))}</tbody>
      </table>}
      {form && <RoleForm role={form.role} base={base} onClose={() => setForm(null)} onSaved={form.view ? undefined : () => { setForm(null); void roles.reload(); }} />}
    </>
  );
}
