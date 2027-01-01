import { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminDeleteUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { tempPassword } from '../../shared/domain/temp-password';
import { cognitoStatus as lookUp, inviteStatuses, resendInvite } from '../../shared/domain/invites';
import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { userRepo } from '../../shared/db/repos';
import { runWithTenant } from '../../shared/db/tenant-context';
import { newId, nowIso } from '../../shared/db/util';
import { conflict, duplicate, forbidden, notFound } from '../../shared/http/errors';
import { getPlatformTenantId, getTenant, isPlatformAdmin, listTenants, markTenantActive, provisionTenantDefaults, putTenant } from '../../shared/domain/tenants';
import { createRole, deleteRole, listRoles, updateRole } from '../../shared/domain/roles';
import { CreateRoleInput, UpdateRoleInput } from '../../shared/types/role';
import { markSamplePending } from '../../shared/domain/sample-data';
import { CreateTenantInput, type AdminInviteStatus, type Tenant } from '../../shared/types/tenant';
import type { User } from '../../shared/types/user';

/*
 * Customer companies, for the Salesync platform admin only.
 * POST /tenants creates a company: a new tenant id, its roles and defaults, then its first admin,
 * whom Cognito emails a temporary password. On first sign-in Salesync makes them choose their own.
 */
const cognito = new CognitoIdentityProviderClient({});
const poolId = () => process.env.USER_POOL_ID as string;
const cognitoStatus = (email: string) => lookUp(cognito, email);
const router = createRouter();

async function requirePlatformAdmin(req: Req): Promise<void> {
  if (!(await isPlatformAdmin(req))) throw forbidden('Only the Salesync platform admin can manage companies');
}

router.get('/platform/access', withAuth(null, NoBody, async (req) => ({ isPlatformAdmin: await isPlatformAdmin(req) })));

router.get('/tenants', withAuth('users:manage', NoBody, async (req) => {
  await requirePlatformAdmin(req);
  const [companies, platformId] = await Promise.all([listTenants(), getPlatformTenantId()]);
  const states = await inviteStatuses(cognito, companies.map((t) => t.adminEmail));
  return { items: companies.map((t, i) => ({ ...t, adminStatus: states[i]!, isPlatform: t.id === platformId })) };
}));

router.post('/tenants', withAuth('users:manage', CreateTenantInput, async (req, body) => {
  await requirePlatformAdmin(req);
  // A person belongs to one company. Refuse before anything is written, so a taken email leaves no half-made company behind.
  if ((await cognitoStatus(body.adminEmail)).exists) throw duplicate('That email already has a Salesync account. Each person can belong to one company only.');

  const tenantId = newId();
  const now = nowIso();
  const tenant: Tenant = { id: tenantId, name: body.companyName, adminName: body.adminName, adminEmail: body.adminEmail, adminUserId: null, status: 'provisioning', createdAt: now, createdBy: req.ctx.userId };
  await putTenant(tenant);

  return runWithTenant(tenantId, async () => {
    const roles = await provisionTenantDefaults(req.ctx.userId);
    const created = await cognito.send(new AdminCreateUserCommand({
      UserPoolId: poolId(), Username: body.adminEmail, DesiredDeliveryMediums: ['EMAIL'], TemporaryPassword: tempPassword(),
      UserAttributes: [{ Name: 'email', Value: body.adminEmail }, { Name: 'email_verified', Value: 'true' }, { Name: 'name', Value: body.adminName }],
    })).catch((e: { name?: string }) => { if (e.name === 'UsernameExistsException') throw duplicate('That email already has a Salesync account. Each person can belong to one company only.'); throw e; });
    const sub = created.User?.Attributes?.find((a) => a.Name === 'sub')?.Value;
    if (!sub) throw new Error('Cognito did not return a sub');
    const admin: User = { id: sub, tenantId, email: body.adminEmail, name: body.adminName, roleId: roles.admin!, isActive: true, avatarUrl: null, timezone: null, lastLoginAt: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null };
    try { await userRepo.create(admin); }
    catch (e) { await cognito.send(new AdminDeleteUserCommand({ UserPoolId: poolId(), Username: body.adminEmail })).catch(() => undefined); throw e; }
    await markTenantActive(tenantId, sub);
    // Example records appear the first time anyone in the company opens Salesync (handlers/sample-data).
    await markSamplePending();
    return { ...tenant, status: 'active' as const, adminUserId: sub, adminStatus: 'invited' as AdminInviteStatus, isPlatform: false };
  });
}, { status: 201 }));

// Cognito's temporary password expires (7 days by default). This sends a fresh one to a first admin who hasn't signed in yet.
router.post('/tenants/{id}/resend-invite', withAuth('users:manage', NoBody, async (req) => {
  await requirePlatformAdmin(req);
  const id = req.params.id!;
  const tenant = id.length <= 64 ? await getTenant(id) : null;
  if (!tenant) throw notFound('company');
  const state = await cognitoStatus(tenant.adminEmail);
  if (!state.exists) throw notFound('admin account');
  if (state.status !== 'FORCE_CHANGE_PASSWORD') throw conflict('This admin has already set their password. They can use "Forgot password?" on the sign-in page.');
  await resendInvite(cognito, tenant.adminEmail);
  return { ok: true };
}));

// The company's roles, as its own admins see them in Settings. The work runs inside that company, never the platform's own.
async function inCompany<T>(req: Req, work: () => Promise<T>): Promise<T> {
  await requirePlatformAdmin(req);
  const id = req.params.id!;
  const tenant = id.length <= 64 ? await getTenant(id) : null;
  if (!tenant || tenant.status !== 'active') throw notFound('company');
  return runWithTenant(tenant.id, work);
}
const roleId = (req: Req): string => {
  const id = req.params.roleId!;
  if (id.length > 64) throw notFound('role');
  return id;
};
router.get('/tenants/{id}/roles', withAuth('users:manage', NoBody, (req) => inCompany(req, listRoles)));
router.post('/tenants/{id}/roles', withAuth('users:manage', CreateRoleInput, (req, body) => inCompany(req, () => createRole(req, body)), { status: 201 }));
router.patch('/tenants/{id}/roles/{roleId}', withAuth('users:manage', UpdateRoleInput, (req, body) => inCompany(req, () => updateRole(req, roleId(req), body))));
router.delete('/tenants/{id}/roles/{roleId}', withAuth('users:manage', NoBody, (req) => inCompany(req, () => deleteRole(req, roleId(req)))));

export const handler = router.handle;
