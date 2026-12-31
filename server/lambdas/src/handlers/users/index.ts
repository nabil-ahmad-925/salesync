import { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminDeleteUserCommand, AdminDisableUserCommand, AdminEnableUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { roleRepo, userRepo } from '../../shared/db/repos';
import { badRequest, conflict, duplicate, forbidden, notFound } from '../../shared/http/errors';
import { newId, nowIso } from '../../shared/db/util';
import { tempPassword } from '../../shared/domain/temp-password';
import { inviteStatuses, cognitoStatus, resendInvite } from '../../shared/domain/invites';
import { isPlatformAdmin } from '../../shared/domain/tenants';
import { CreateRoleInput, UpdateRoleInput, Role } from '../../shared/types/role';
import { InviteUserInput, SetUserRoleInput, UpdateMeInput, UpdateUserInput, type User } from '../../shared/types/user';
import { clearPermissionCache } from '../../shared/http/permissions';
import { pageLimit } from '../../shared/http/list';
import { doc, tables } from '../../shared/db/client';
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';

const cognito = new CognitoIdentityProviderClient({});
const poolId = () => process.env.USER_POOL_ID as string;
const router = createRouter();

// Only the built-in admin role counts. A custom role that happens to be called "admin" is an ordinary role.
const isAdminRole = async (roleId: string) => { const role = await roleRepo.get(roleId); return !!role?.isSystem && role.name === 'admin'; };
// An over-long id would exceed the database key limit (a 500); no record can have one.
const idParam = (req: { params: Record<string, string | undefined> }, what: string): string => {
  const id = req.params.id!;
  if (id.length > 64) throw notFound(what);
  return id;
};
async function assertRoleNameFree(name: string, exceptId?: string): Promise<void> {
  const wanted = name.trim().toLowerCase();
  const taken = (await roleRepo.all('CONFIG#ROLE')).some((r) => r.id !== exceptId && r.name.trim().toLowerCase() === wanted);
  if (taken) throw duplicate('A role with that name already exists');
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

// The platform admin manages companies, not a team: the Team actions are for customer companies' admins only.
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

// People can change their own name and timezone. Email, role and active status stay with their admin.
router.patch('/me', withAuth(null, UpdateMeInput, async (req, body) => userRepo.update(req.ctx.userId, body)));

// Each person comes with their sign-in state from Cognito (invited / active / disabled), for the Team screen.
router.get('/users', withAuth('users:manage', NoBody, async (req) => {
  await requireCompanyAdmin(req);
  const page = await userRepo.query({ index: 'GSI2', pk: 'TYPE#USER', limit: pageLimit(req.query), cursor: req.query.cursor });
  const states = await inviteStatuses(cognito, page.items.map((u) => u.email));
  return { ...page, items: page.items.map((u, i) => ({ ...u, inviteStatus: states[i]! })) };
}));

router.post('/users/{id}/resend-invite', withAuth('users:manage', NoBody, async (req) => {
  await requireCompanyAdmin(req);
  const user = await userRepo.require(idParam(req, 'user'), 'user');
  if (!user.isActive) throw conflict('This person is deactivated. Reactivate them first.');
  const state = await cognitoStatus(cognito, user.email);
  if (!state.exists) throw notFound('sign-in account');
  if (state.status !== 'FORCE_CHANGE_PASSWORD') throw conflict('This person has already set their password. They can use "Forgot password?" on the sign-in page.');
  await resendInvite(cognito, user.email);
  return { ok: true };
}));

router.post('/users', withAuth('users:manage', InviteUserInput, async (req, body) => {
  await requireCompanyAdmin(req);
  const role = await roleRepo.get(body.roleId);
  if (!role) throw badRequest('Unknown roleId');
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

router.patch('/users/{id}', withAuth('users:manage', UpdateUserInput, async (req, body) => {
  await requireCompanyAdmin(req);
  const user = await userRepo.require(idParam(req, 'user'), 'user');
  if (body.isActive === false && user.id === req.ctx.userId) throw conflict('You cannot deactivate your own account');
  if (body.isActive === false) await assertNotLastAdmin(user);
  const updated = await userRepo.update(user.id, body);
  if (body.isActive !== undefined && body.isActive !== user.isActive) {
    const Cmd = body.isActive ? AdminEnableUserCommand : AdminDisableUserCommand;
    await cognito.send(new Cmd({ UserPoolId: poolId(), Username: user.email }));
  }
  return updated;
}));

router.put('/users/{id}/role', withAuth('users:manage', SetUserRoleInput, async (req, body) => {
  await requireCompanyAdmin(req);
  const user = await userRepo.require(idParam(req, 'user'), 'user');
  if (!(await roleRepo.get(body.roleId))) throw badRequest('Unknown roleId');
  if (user.roleId !== body.roleId) await assertNotLastAdmin(user);
  return userRepo.update(user.id, { roleId: body.roleId });
}));

router.get('/roles', withAuth('roles:manage', NoBody, async () => ({ items: await roleRepo.all('CONFIG#ROLE') })));
router.post('/roles', withAuth('roles:manage', CreateRoleInput, async (req, body) => {
  await assertRoleNameFree(body.name);
  const now = nowIso();
  const role = Role.parse({ id: newId(), name: body.name, permissions: [...new Set(body.permissions)], isSystem: false, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null });
  return roleRepo.create(role);
}, { status: 201 }));
router.get('/roles/{id}', withAuth('roles:manage', NoBody, async (req) => roleRepo.require(idParam(req, 'role'), 'role')));
router.patch('/roles/{id}', withAuth('roles:manage', UpdateRoleInput, async (req, body) => {
  const role = await roleRepo.require(idParam(req, 'role'), 'role');
  if (role.isSystem && body.name && body.name !== role.name) throw forbidden('System roles cannot be renamed');
  if (body.name && body.name.toLowerCase() !== role.name.trim().toLowerCase()) await assertRoleNameFree(body.name, role.id);
  const permissions = body.permissions ? [...new Set(body.permissions)] : undefined;
  if (role.isSystem && role.name === 'admin' && permissions && !(permissions.includes('users:manage') && permissions.includes('roles:manage'))) {
    throw forbidden('The admin role must keep users:manage and roles:manage');
  }
  const updated = await roleRepo.update(role.id, { ...body, ...(permissions ? { permissions } : {}) });
  clearPermissionCache();
  return updated;
}));
router.delete('/roles/{id}', withAuth('roles:manage', NoBody, async (req) => {
  const role = await roleRepo.require(idParam(req, 'role'), 'role');
  if (role.isSystem) throw forbidden('System roles cannot be deleted');
  const users = await userRepo.all('TYPE#USER', { index: 'GSI2' });
  if (users.some((u) => u.roleId === role.id)) throw conflict('A role cannot be deleted while a user holds it');
  await doc.send(new TransactWriteCommand({ TransactItems: [{ Delete: { TableName: tables.settings, Key: roleRepo.metaKey(role.id) } }] }));
  clearPermissionCache();
  return { ok: true };
}));

export const handler = router.handle;
