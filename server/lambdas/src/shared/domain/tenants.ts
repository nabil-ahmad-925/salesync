import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { channelRepo, fieldOptionRepo, pipelineRepo, roleRepo } from '../db/repos';
import { tables } from '../db/client';
import { transact } from '../db/tx';
import { newId, nowIso } from '../db/util';
import { SYSTEM_ROLES } from '../types/permissions';
import { Role } from '../types/role';
import { Channel, FieldOption } from '../types/config';
import { Pipeline, type Stage } from '../types/pipeline';
import { Tenant } from '../types/tenant';
import { stagePut } from './deals';

/*
 * Everything a brand-new company needs before its first person can use Salesync.
 * Used by POST /tenants (the platform admin's "Create company") and by the deploy-time platform setup (domain/platform.ts), so both build a company the same way.
 * Every function here must run inside runWithTenant(<the company's id>). Each step skips what already exists, so a rerun is safe.
 */

export const SYSTEM_ACTOR = '0'.repeat(26);
const audit = (by: string) => { const now = nowIso(); return { id: newId(), createdAt: now, updatedAt: now, createdBy: by, deletedAt: null }; };

/** The four built-in roles. Returns their ids by name. Brings the permissions of existing built-in roles up to date. */
export async function ensureSystemRoles(by = SYSTEM_ACTOR): Promise<Record<string, string>> {
  const existing = await roleRepo.all('CONFIG#ROLE');
  const ids: Record<string, string> = {};
  for (const [name, permissions] of Object.entries(SYSTEM_ROLES)) {
    const found = existing.find((r) => r.name === name && r.isSystem);
    if (found) {
      ids[name] = found.id;
      if (JSON.stringify([...found.permissions].sort()) !== JSON.stringify([...permissions].sort())) await roleRepo.update(found.id, { permissions });
      continue;
    }
    ids[name] = (await roleRepo.create(Role.parse({ ...audit(by), name, permissions, isSystem: true }))).id;
  }
  return ids;
}

async function ensureChannels(by: string): Promise<Record<string, string>> {
  const existing = await channelRepo.all('CONFIG#CHANNEL');
  const out: Record<string, string> = {};
  for (const [order, [key, name, color]] of ([['linkedin', 'LinkedIn', '#0a66c2'], ['upwork', 'Upwork', '#14a800']] as const).entries()) {
    const found = existing.find((c) => c.key === key);
    out[key] = found?.id ?? (await channelRepo.create(Channel.parse({ ...audit(by), key, name, color, order, isActive: true }))).id;
  }
  return out;
}

async function ensurePipeline(name: string, channelId: string, stageNames: string[], by: string): Promise<void> {
  const existing = (await pipelineRepo.query({ index: 'GSI2', pk: 'TYPE#PIPELINE', limit: 100 })).items;
  if (existing.some((p) => p.name === name)) return;
  const pipeline = Pipeline.parse({ ...audit(by), name, order: existing.length, isVisible: true, defaultChannelId: channelId, dealProbabilityEnabled: false });
  const stages: Stage[] = stageNames.map((n, order) => ({ id: newId(), pipelineId: pipeline.id, name: n, order, probability: Math.round(((order + 1) / stageNames.length) * 100), rottenAfterDays: null }));
  await transact([pipelineRepo.buildPut(pipeline), ...stages.map(stagePut)]);
}

async function ensureFieldOptions(by: string): Promise<void> {
  const existing = await fieldOptionRepo.all('CONFIG#FIELDOPT');
  const sets: [FieldOption['fieldKey'], string[]][] = [
    ['contact.status', ['Connection request sent', 'Connected', 'Replied', 'Meeting booked', 'Not interested']],
    ['organization.industry', ['Software', 'E-commerce', 'Healthcare', 'Finance', 'Education', 'Real estate', 'Marketing', 'Other']],
  ];
  for (const [fieldKey, labels] of sets) {
    for (const [order, label] of labels.entries()) {
      if (existing.some((o) => o.fieldKey === fieldKey && o.label === label)) continue;
      await fieldOptionRepo.create(FieldOption.parse({ ...audit(by), fieldKey, label, color: '#64748b', order, isActive: true }));
    }
  }
}

/** Roles, channels, the LinkedIn and Upwork pipelines, and the dropdown lists. Returns the role ids by name. */
export async function provisionTenantDefaults(by = SYSTEM_ACTOR): Promise<Record<string, string>> {
  const roles = await ensureSystemRoles(by);
  const ch = await ensureChannels(by);
  await ensurePipeline('LinkedIn', ch.linkedin!, ['Qualified', 'Demo Scheduled', 'Demo Completed', 'Proposal Made', 'Negotiations', 'Contract Signed'], by);
  await ensurePipeline('Upwork', ch.upwork!, ['Proposal Sent', 'Client Replied', 'Interview', 'Offer', 'Contract Signed'], by);
  await ensureFieldOptions(by);
  return roles;
}

/*
 * The company list. It lives in the tenants table, outside any one company's data, so the platform admin can see every company.
 * The table is read directly (not through the tenant-scoped client) because it is the one place that spans companies.
 * Key: pk TENANT#<id>, sk COMPANY.
 */
const registry = DynamoDBDocumentClient.from(
  new DynamoDBClient(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
  { marshallOptions: { removeUndefinedValues: true } },
);
const key = (id: string) => ({ pk: `TENANT#${id}`, sk: 'COMPANY' });
const strip = (item: Record<string, unknown>): Tenant => { const { pk: _pk, sk: _sk, ...rest } = item; return Tenant.parse(rest); };

export async function putTenant(t: Tenant): Promise<void> {
  await registry.send(new PutCommand({ TableName: tables.tenants, Item: { ...key(t.id), ...Tenant.parse(t) }, ConditionExpression: 'attribute_not_exists(pk)' }));
}
export async function getTenant(id: string): Promise<Tenant | null> {
  const r = await registry.send(new GetCommand({ TableName: tables.tenants, Key: key(id) }));
  return r.Item ? strip(r.Item) : null;
}
export async function markTenantActive(id: string, adminUserId: string): Promise<void> {
  await registry.send(new UpdateCommand({
    TableName: tables.tenants, Key: key(id), ConditionExpression: 'attribute_exists(pk)',
    UpdateExpression: 'SET #s = :s, adminUserId = :u', ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':s': 'active', ':u': adminUserId },
  }));
}
/** Every company, newest first. A scan is fine: the table holds one small item per company. */
export async function listTenants(): Promise<Tenant[]> {
  const out: Tenant[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const page = await registry.send(new ScanCommand({ TableName: tables.tenants, FilterExpression: 'sk = :c', ExpressionAttributeValues: { ':c': 'COMPANY' }, ExclusiveStartKey: start }));
    for (const item of page.Items ?? []) out.push(strip(item));
    start = page.LastEvaluatedKey;
  } while (start);
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/*
 * Which company is the platform (Salesync's own company). One small item in the tenants table: pk PLATFORM, sk PLATFORM.
 * The deploy-time setup (domain/platform.ts) writes it from SALESYNC_PLATFORM_ADMIN_EMAIL, so nobody looks up or pastes a tenant id.
 * Kept in memory for a minute per Lambda container, since every platform check would otherwise read it.
 */
const PLATFORM_KEY = { pk: 'PLATFORM', sk: 'PLATFORM' };
let platformCache: { id: string | null; at: number } | null = null;

export async function getPlatformTenantId(): Promise<string | null> {
  if (platformCache && Date.now() - platformCache.at < 60_000) return platformCache.id;
  const r = await registry.send(new GetCommand({ TableName: tables.tenants, Key: PLATFORM_KEY }));
  const id = typeof r.Item?.tenantId === 'string' ? r.Item.tenantId : null;
  platformCache = { id, at: Date.now() };
  return id;
}
/** Pass null to clear it, after which nobody is a platform admin. */
export async function setPlatformTenantId(id: string | null): Promise<void> {
  if (id) await registry.send(new PutCommand({ TableName: tables.tenants, Item: { ...PLATFORM_KEY, tenantId: id, updatedAt: nowIso() } }));
  else await registry.send(new DeleteCommand({ TableName: tables.tenants, Key: PLATFORM_KEY }));
  platformCache = null;
}

/** The platform admin is an admin of the platform's own company. Only the deploy setting decides that company; no role can grant it. */
export async function isPlatformAdmin(req: { ctx: { tenantId: string }; can: (p: 'users:manage') => boolean }): Promise<boolean> {
  if (!req.can('users:manage')) return false;
  const platform = await getPlatformTenantId();
  return !!platform && req.ctx.tenantId === platform;
}
