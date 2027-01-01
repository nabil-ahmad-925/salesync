import { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { tempPassword } from './temp-password';
import { userRepo } from '../db/repos';
import { runWithTenant } from '../db/tenant-context';
import { newId, nowIso } from '../db/util';
import type { User } from '../types/user';
import { SYSTEM_ACTOR, getPlatformTenantId, getTenant, provisionTenantDefaults, putTenant, setPlatformTenantId } from './tenants';

export interface PlatformSetupInput { adminEmail: string; adminName?: string; companyName?: string }
export interface PlatformSetupResult { tenantId: string; adminUserId: string; invited: boolean; createdCompany: boolean }

const subOf = (attrs?: { Name?: string; Value?: string }[]) => attrs?.find((a) => a.Name === 'sub')?.Value;

export async function setUpPlatform(input: PlatformSetupInput, cognito = new CognitoIdentityProviderClient({})): Promise<PlatformSetupResult> {
  const email = input.adminEmail.trim().toLowerCase();
  if (!email.includes('@')) throw new Error(`The platform admin email "${input.adminEmail}" is not an email address`);
  const name = input.adminName?.trim() || email.split('@')[0]!;
  const poolId = process.env.USER_POOL_ID;
  if (!poolId) throw new Error('USER_POOL_ID is required');

  let sub: string | undefined;
  let invited = false;
  try {
    sub = subOf((await cognito.send(new AdminGetUserCommand({ UserPoolId: poolId, Username: email }))).UserAttributes);
  } catch (e) {
    if ((e as { name?: string }).name !== 'UserNotFoundException') throw e;
    const created = await cognito.send(new AdminCreateUserCommand({
      UserPoolId: poolId, Username: email, DesiredDeliveryMediums: ['EMAIL'], TemporaryPassword: tempPassword(),
      UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }, { Name: 'name', Value: name }],
    }));
    sub = subOf(created.User?.Attributes);
    invited = true;
  }
  if (!sub) throw new Error('Cognito did not return the platform admin\'s sub');

  const existing = (await userRepo.query({ index: 'GSI1', pk: `USER#${sub}`, limit: 1 })).items[0] ?? null;
  const tenantId = existing?.tenantId ?? (await getPlatformTenantId()) ?? newId();

  const adminUserId = sub;
  await runWithTenant(tenantId, async () => {
    const roles = await provisionTenantDefaults();
    const adminRoleId = roles.admin!;
    if (!existing) {
      const now = nowIso();
      const admin: User = { id: adminUserId, tenantId, email, name, roleId: adminRoleId, isActive: true, avatarUrl: null, timezone: null, lastLoginAt: null, createdAt: now, updatedAt: now, createdBy: SYSTEM_ACTOR, deletedAt: null };
      await userRepo.create(admin);
    } else if (existing.roleId !== adminRoleId || !existing.isActive) {
      // The deploy setting is the source of truth: the platform admin can't be locked out by a role change in the app.
      await userRepo.update(adminUserId, { roleId: adminRoleId, isActive: true });
    }
  });

  let createdCompany = false;
  if (!(await getTenant(tenantId))) {
    try {
      await putTenant({ id: tenantId, name: input.companyName?.trim() || 'Salesync', adminName: existing?.name ?? name, adminEmail: email, adminUserId, status: 'active', createdAt: nowIso(), createdBy: SYSTEM_ACTOR });
      createdCompany = true;
    } catch (e) {
      if ((e as { name?: string }).name !== 'ConditionalCheckFailedException') throw e; // added by a run at the same moment
    }
  }
  await setPlatformTenantId(tenantId);
  return { tenantId, adminUserId, invited, createdCompany };
}
