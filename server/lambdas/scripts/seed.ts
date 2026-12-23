   
                                                                                                         
                                                                                     
  
                                                                                                       
   
import { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { channelRepo, fieldOptionRepo, pipelineRepo, roleRepo, userRepo } from '../src/shared/db/repos';
import { SYSTEM_ROLES } from '../src/shared/types/permissions';
import { Role } from '../src/shared/types/role';
import { Channel, FieldOption } from '../src/shared/types/config';
import { Pipeline, type Stage } from '../src/shared/types/pipeline';
import { stagePut } from '../src/shared/domain/deals';
import { transact } from '../src/shared/db/tx';
import { newId, nowIso } from '../src/shared/db/util';
import { runWithTenant } from '../src/shared/db/tenant-context';

const SYSTEM = '0'.repeat(26);                                         
const audit = () => { const now = nowIso(); return { id: newId(), createdAt: now, updatedAt: now, createdBy: SYSTEM, deletedAt: null }; };

async function seedRoles() {
  const existing = await roleRepo.all('CONFIG#ROLE');
  const ids: Record<string, string> = {};
  for (const [name, permissions] of Object.entries(SYSTEM_ROLES)) {
    const found = existing.find((r) => r.name === name && r.isSystem);
    if (found) { ids[name] = found.id; if (JSON.stringify([...found.permissions].sort()) !== JSON.stringify([...permissions].sort())) await roleRepo.update(found.id, { permissions }); continue; }
    const role = await roleRepo.create(Role.parse({ ...audit(), name, permissions, isSystem: true }));
    ids[name] = role.id; console.log('role', name);
  }
  return ids;
}

async function seedAdmin(adminRoleId: string) {
  const tenantId = process.env.SALESYNC_TENANT_ID;
  if (!tenantId) throw new Error('SALESYNC_TENANT_ID is required');
  const email = (process.env.ADMIN_EMAIL ?? 'husnain@irislabs.net').toLowerCase();
  const poolId = process.env.USER_POOL_ID;
  if (!poolId) throw new Error('USER_POOL_ID is required');
  const cognito = new CognitoIdentityProviderClient({});
  let sub: string | undefined;
  try {
    const got = await cognito.send(new AdminGetUserCommand({ UserPoolId: poolId, Username: email }));
    sub = got.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
  } catch (e) {
    if ((e as { name?: string }).name !== 'UserNotFoundException') throw e;
    const created = await cognito.send(new AdminCreateUserCommand({ UserPoolId: poolId, Username: email, DesiredDeliveryMediums: ['EMAIL'], UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] }));
    sub = created.User?.Attributes?.find((a) => a.Name === 'sub')?.Value;
    console.log('invited first admin', email);
  }
  if (!sub) throw new Error('Could not read the Cognito sub');
  if (await userRepo.get(sub)) return;
  const now = nowIso();
  await userRepo.create({ id: sub, tenantId, email, name: process.env.ADMIN_NAME ?? 'Husnain', roleId: adminRoleId, isActive: true, avatarUrl: null, timezone: 'Asia/Karachi', lastLoginAt: null, createdAt: now, updatedAt: now, createdBy: sub, deletedAt: null });
}

async function seedChannels() {
  const existing = await channelRepo.all('CONFIG#CHANNEL');
  const out: Record<string, string> = {};
  for (const [order, [key, name, color]] of ([['linkedin', 'LinkedIn', '#0a66c2'], ['upwork', 'Upwork', '#14a800'], ['campaigns', 'Campaigns', '#f59e0b']] as const).entries()) {
    const found = existing.find((c) => c.key === key);
    out[key] = found?.id ?? (await channelRepo.create(Channel.parse({ ...audit(), key, name, color, order, isActive: true }))).id;
  }
  return out;
}

async function seedPipeline(name: string, channelId: string, stageNames: string[]) {
  const existing = (await pipelineRepo.query({ index: 'GSI2', pk: 'TYPE#PIPELINE', limit: 100 })).items;
  if (existing.some((p) => p.name === name)) return;
  const pipeline = Pipeline.parse({ ...audit(), name, order: existing.length, isVisible: true, defaultChannelId: channelId, dealProbabilityEnabled: false });
  const stages: Stage[] = stageNames.map((n, order) => ({ id: newId(), pipelineId: pipeline.id, name: n, order, probability: Math.round(((order + 1) / stageNames.length) * 100), rottenAfterDays: null }));
  await transact([pipelineRepo.buildPut(pipeline), ...stages.map(stagePut)]);
  console.log('pipeline', name);
}

async function seedOptions() {
  const existing = await fieldOptionRepo.all('CONFIG#FIELDOPT');
  const sets: [FieldOption['fieldKey'], string[]][] = [
    ['contact.status', ['Connection request sent', 'Connected', 'Replied', 'Meeting booked', 'Not interested']],
    ['organization.industry', ['Software', 'E-commerce', 'Healthcare', 'Finance', 'Education', 'Real estate', 'Marketing', 'Other']],
  ];
  for (const [fieldKey, labels] of sets) {
    for (const [order, label] of labels.entries()) {
      if (existing.some((o) => o.fieldKey === fieldKey && o.label === label)) continue;
      await fieldOptionRepo.create(FieldOption.parse({ ...audit(), fieldKey, label, color: '#64748b', order, isActive: true }));
    }
  }
}

async function main() {
  const tenantId = process.env.SALESYNC_TENANT_ID;
  if (!tenantId) throw new Error('SALESYNC_TENANT_ID is required');
  await runWithTenant(tenantId, async () => {
    const roles = await seedRoles();
    await seedAdmin(roles.admin!);
    const ch = await seedChannels();
    await seedPipeline('LinkedIn', ch.linkedin!, ['Qualified', 'Demo Scheduled', 'Demo Completed', 'Proposal Made', 'Negotiations', 'Contract Signed']);
    await seedPipeline('Upwork', ch.upwork!, ['Proposal Sent', 'Client Replied', 'Interview', 'Offer', 'Contract Signed']);
    await seedOptions();
    console.log('seed done');
  });
}
main().catch((e) => { console.error(e); process.exit(1); });
