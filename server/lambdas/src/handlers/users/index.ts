import { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminDeleteUserCommand, AdminDisableUserCommand, AdminEnableUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { roleRepo, userRepo } from '../../shared/db/repos';
import { badRequest, conflict, duplicate, forbidden, notFound } from '../../shared/http/errors';
import { nowIso } from '../../shared/db/util';
import { tempPassword } from '../../shared/domain/temp-password';
import { inviteStatuses, cognitoStatus, resendInvite } from '../../shared/domain/invites';
import { isPlatformAdmin } from '../../shared/domain/tenants';
import { CreateRoleInput, UpdateRoleInput } from '../../shared/types/role';
import { InviteUserInput, SetUserRoleInput, UpdateMeInput, UpdateUserInput, type User } from '../../shared/types/user';
import { assertWithinOwn, createRole, deleteRole, listRoles, updateRole } from '../../shared/domain/roles';
import { pageLimit, slicePage } from '../../shared/http/list';

const cognito = new CognitoIdentityProviderClient({});
const poolId = () => process.env.USER_POOL_ID as string;
const router = createRouter();

// Only the built-in admin role counts. A custom role that happens to be called "admin" is an ordinary role.
const isAdminRole = async (roleId: string) => { const role = await roleRepo.get(roleId); return !!role?.isSystem && role.name === 'admin'; };
const idParam = (req: { params: Record<string, string | undefined> }, what: string): string => {
  const id = req.params.id!;
  if (id.length > 64) throw notFound(what);
  return id;
};
async function assertMayManage(req: Req, roleId: string): Promise<void> {
  assertWithinOwn(req, (await roleRepo.get(roleId))?.permissions ?? []);
}
async function activeAdminCount(): Promise<number> {
  const adminRole = (await roleRepo.all('CONFIG#ROLE')).find((r) => r.isSystem && r.name === 'admin');
  if (!adminRole) return 0;
  const users = await userRepo.all('TYPE#USER', { index: 'GSI2' });
  return users.filter((u) => u.isActive && u.roleId === adminRole.id).length;
}
async function assertNotLastAdmin(user: User) {
  if (user.isActive && (await isAdminRole(user.roleId)) && (await activeAdminCount()) <= 1) {
    throw conflict('The last active admin cannot be demoted or deactivated');
  }
}

async function requireCompanyAdmin(req: Parameters<typeof isPlatformAdmin>[0]): Promise<void> {
  if (await isPlatformAdmin(req)) throw forbidden('The Salesync platform admin manages companies, not a team. Each company\'s admin invites their own people.');
}

router.get('/me', withAuth(null, NoBody, async (req) => {
  const user = await userRepo.require(req.ctx.userId, 'user');
  const role = await roleRepo.get(user.roleId);
  const last = user.lastLoginAt ? Date.parse(user.lastLoginAt) : 0;
  if (Date.now() - last > 3_600_000) await userRepo.update(user.id, { lastLoginAt: nowIso() }).catch(() => undefined);
  return { user, role: role ? { id: role.id, name: role.name } : null, permissions: [...req.permissions] };
}));

router.patch('/me', withAuth(null, UpdateMeInput, async (req, body) => userRepo.update(req.ctx.userId, body)));

const teamStatus = (u: User & { inviteStatus: string }) => (!u.isActive ? 'deactivated' : u.inviteStatus === 'invited' || u.inviteStatus === 'active' ? u.inviteStatus : 'unknown');
// `status` asks for the Team page: by name, searchable, with how many people have each status. Only Cognito knows who has signed in, so everyone is looked up.
async function teamPage(q: Record<string, string>) {
  if (!['all', 'active', 'invited', 'deactivated', 'unknown'].includes(q.status!)) throw badRequest('status must be all, active, invited, deactivated or unknown');
  const people = (await userRepo.all('TYPE#USER', { index: 'GSI2' })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const active = people.filter((u) => u.isActive);
  const found = await inviteStatuses(cognito, active.map((u) => u.email));
  const stateOf = new Map(active.map((u, i) => [u.id, found[i]!]));
  const members = people.map((u) => ({ ...u, inviteStatus: stateOf.get(u.id) ?? ('disabled' as const) }));
  const counts: Record<string, number> = { all: members.length };
  for (const m of members) counts[teamStatus(m)] = (counts[teamStatus(m)] ?? 0) + 1;
  const needle = (q.q ?? '').trim().toLowerCase();
  const fit = members.filter((m) => (q.status === 'all' || teamStatus(m) === q.status) && (!needle || m.name.toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle)));
  return { ...slicePage(fit, q), counts };
}

router.get('/users', withAuth('users:read', NoBody, async (req) => {
  await requireCompanyAdmin(req);
  if (req.query.status) return teamPage(req.query);
  const page = await userRepo.query({ index: 'GSI2', pk: 'TYPE#USER', limit: pageLimit(req.query), cursor: req.query.cursor });
  const states = await inviteStatuses(cognito, page.items.map((u) => u.email));
  return { ...page, items: page.items.map((u, i) => ({ ...u, inviteStatus: states[i]! })) };
}));

router.post('/users/{id}/resend-invite', withAuth('users:create', NoBody, async (req) => {
  await requireCompanyAdmin(req);
  const user = await userRepo.require(idParam(req, 'user'), 'user');
  if (!user.isActive) throw conflict('This person is deactivated. Reactivate them first.');
  const state = await cognitoStatus(cognito, user.email);
  if (!state.exists) throw notFound('sign-in account');
  if (state.status !== 'FORCE_CHANGE_PASSWORD') throw conflict('This person has already set their password. They can use "Forgot password?" on the sign-in page.');
  await resendInvite(cognito, user.email);
  return { ok: true };
}));

router.post('/users', withAuth('users:create', InviteUserInput, async (req, body) => {
  await requireCompanyAdmin(req);
  const role = await roleRepo.get(body.roleId);
  if (!role) throw badRequest('Unknown roleId');
  assertWithinOwn(req, role.permissions);
  const created = await cognito.send(new AdminCreateUserCommand({
    UserPoolId: poolId(), Username: body.email, DesiredDeliveryMediums: ['EMAIL'], TemporaryPassword: tempPassword(),
    UserAttributes: [{ Name: 'email', Value: body.email }, { Name: 'email_verified', Value: 'true' }, { Name: 'name', Value: body.name }],
  })).catch((e: { name?: string }) => { if (e.name === 'UsernameExistsException') throw duplicate('That email already has a Salesync account. Each person can belong to one company only.'); throw e; });
  const sub = created.User?.Attributes?.find((a) => a.Name === 'sub')?.Value;
  if (!sub) throw new Error('Cognito did not return a sub');
  const now = nowIso();
  const user: User = { id: sub, tenantId: req.ctx.tenantId, email: body.email, name: body.name, roleId: body.roleId, isActive: true, avatarUrl: null, timezone: null, lastLoginAt: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null };
  try { await userRepo.create(user); }
  catch (e) { await cognito.send(new AdminDeleteUserCommand({ UserPoolId: poolId(), Username: body.email })).catch(() => undefined); throw e; }
  return user;
}, { status: 201 }));

router.patch('/users/{id}', withAuth('users:update', UpdateUserInput, async (req, body) => {
  await requireCompanyAdmin(req);
  const user = await userRepo.require(idParam(req, 'user'), 'user');
  await assertMayManage(req, user.roleId);
  if (body.isActive === false && user.id === req.ctx.userId) throw conflict('You cannot deactivate your own account');
  if (body.isActive === false) await assertNotLastAdmin(user);
  const updated = await userRepo.update(user.id, body);
  if (body.isActive !== undefined && body.isActive !== user.isActive) {
    const Cmd = body.isActive ? AdminEnableUserCommand : AdminDisableUserCommand;
    await cognito.send(new Cmd({ UserPoolId: poolId(), Username: user.email }));
  }
  return updated;
}));

router.put('/users/{id}/role', withAuth('users:update', SetUserRoleInput, async (req, body) => {
  await requireCompanyAdmin(req);
  const user = await userRepo.require(idParam(req, 'user'), 'user');
  const next = await roleRepo.get(body.roleId);
  if (!next) throw badRequest('Unknown roleId');
  assertWithinOwn(req, next.permissions);
  await assertMayManage(req, user.roleId);
  if (user.roleId !== body.roleId) await assertNotLastAdmin(user);
  return userRepo.update(user.id, { roleId: body.roleId });
}));

router.get('/roles', withAuth(['roles:read', 'users:read'], NoBody, listRoles));
router.post('/roles', withAuth('roles:create', CreateRoleInput, createRole, { status: 201 }));
router.get('/roles/{id}', withAuth('roles:read', NoBody, async (req) => roleRepo.require(idParam(req, 'role'), 'role')));
router.patch('/roles/{id}', withAuth('roles:update', UpdateRoleInput, (req, body) => updateRole(req, idParam(req, 'role'), body)));
router.delete('/roles/{id}', withAuth('roles:delete', NoBody, (req) => deleteRole(req, idParam(req, 'role'))));

export const handler = router.handle;
