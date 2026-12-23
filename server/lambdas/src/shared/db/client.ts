import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { currentTenantId, requireTenantId } from './tenant-context';

const rawDoc = DynamoDBDocumentClient.from(
  new DynamoDBClient(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
  { marshallOptions: { removeUndefinedValues: true } },
);

export const tables = {
  get organizations() { return process.env.ORGANIZATIONS_TABLE ?? 'salesync-organizations'; },
  get leads() { return process.env.LEADS_TABLE ?? 'salesync-leads'; },
  get deals() { return process.env.DEALS_TABLE ?? 'salesync-deals'; },
  get users() { return process.env.USERS_TABLE ?? 'salesync-users'; },
  get activities() { return process.env.ACTIVITIES_TABLE ?? 'salesync-activities'; },
  get notes() { return process.env.NOTES_TABLE ?? 'salesync-notes'; },
  get files() { return process.env.FILES_TABLE ?? 'salesync-files'; },
  get settings() { return process.env.SETTINGS_TABLE ?? 'salesync-settings'; },
  get relationships() { return process.env.RELATIONSHIPS_TABLE ?? 'salesync-relationships'; },
  get events() { return process.env.EVENTS_TABLE ?? 'salesync-events'; },
  get stats() { return process.env.STATS_TABLE ?? 'salesync-stats'; },
  get contacts() { return process.env.CONTACT_TABLE ?? 'salesync-contact'; },
  get pipelines() { return process.env.PIPELINES_TABLE ?? 'salesync-pipelines'; },
  get products() { return process.env.PRODUCTS_TABLE ?? 'salesync-products'; },
  get schedulingLinks() { return process.env.SCHEDULING_LINKS_TABLE ?? 'salesync-scheduling-links'; },
  get emailAccounts() { return process.env.EMAIL_ACCOUNTS_TABLE ?? 'salesync-email-accounts'; },
  get calendarAccounts() { return process.env.CALENDAR_ACCOUNTS_TABLE ?? 'salesync-calendar-accounts'; },
  get emailThreads() { return process.env.EMAIL_THREADS_TABLE ?? 'salesync-email-threads'; },
  get emailMessages() { return process.env.EMAIL_MESSAGES_TABLE ?? 'salesync-email-messages'; },
  get emailDrafts() { return process.env.EMAIL_DRAFTS_TABLE ?? 'salesync-email-drafts'; },
  get emailTemplates() { return process.env.EMAIL_TEMPLATES_TABLE ?? 'salesync-email-templates'; },
  get projects() { return process.env.PROJECTS_TABLE ?? 'salesync-projects'; },
  get projectTasks() { return process.env.PROJECT_TASKS_TABLE ?? 'salesync-project-tasks'; },
  get canvases() { return process.env.CANVASES_TABLE ?? 'salesync-canvases'; },
  get imports() { return process.env.IMPORTS_TABLE ?? 'salesync-imports'; },
};

const TABLE_KEYS: Record<string, string> = {
  'salesync-organizations': 'organizationId', 'salesync-contact': 'contactItemId', 'salesync-leads': 'leadId',
  'salesync-deals': 'dealId', 'salesync-users': 'userId', 'salesync-activities': 'activityId',
  'salesync-notes': 'noteItemId', 'salesync-files': 'fileId', 'salesync-settings': 'settingId',
  'salesync-relationships': 'relationshipId', 'salesync-events': 'eventId', 'salesync-stats': 'statId',
  'salesync-pipelines': 'pipelineId', 'salesync-products': 'productId', 'salesync-scheduling-links': 'schedulingLinkId',
  'salesync-email-accounts': 'emailAccountId', 'salesync-calendar-accounts': 'calendarAccountId',
  'salesync-email-threads': 'emailThreadId', 'salesync-email-messages': 'emailMessageId',
  'salesync-email-drafts': 'emailDraftId', 'salesync-email-templates': 'emailTemplateId',
  'salesync-projects': 'projectItemId', 'salesync-project-tasks': 'projectTaskId',
  'salesync-canvases': 'canvasItemId', 'salesync-imports': 'importId',
};
const ENV_NAMES: Record<string, string> = {
  'salesync-organizations': 'ORGANIZATIONS_TABLE', 'salesync-contact': 'CONTACT_TABLE', 'salesync-leads': 'LEADS_TABLE',
  'salesync-deals': 'DEALS_TABLE', 'salesync-users': 'USERS_TABLE', 'salesync-activities': 'ACTIVITIES_TABLE',
  'salesync-notes': 'NOTES_TABLE', 'salesync-files': 'FILES_TABLE', 'salesync-settings': 'SETTINGS_TABLE',
  'salesync-relationships': 'RELATIONSHIPS_TABLE', 'salesync-events': 'EVENTS_TABLE', 'salesync-stats': 'STATS_TABLE',
  'salesync-pipelines': 'PIPELINES_TABLE', 'salesync-products': 'PRODUCTS_TABLE', 'salesync-scheduling-links': 'SCHEDULING_LINKS_TABLE',
  'salesync-email-accounts': 'EMAIL_ACCOUNTS_TABLE', 'salesync-calendar-accounts': 'CALENDAR_ACCOUNTS_TABLE',
  'salesync-email-threads': 'EMAIL_THREADS_TABLE', 'salesync-email-messages': 'EMAIL_MESSAGES_TABLE',
  'salesync-email-drafts': 'EMAIL_DRAFTS_TABLE', 'salesync-email-templates': 'EMAIL_TEMPLATES_TABLE',
  'salesync-projects': 'PROJECTS_TABLE', 'salesync-project-tasks': 'PROJECT_TASKS_TABLE',
  'salesync-canvases': 'CANVASES_TABLE', 'salesync-imports': 'IMPORTS_TABLE',
};
const canonicalTable = (table: string): string => Object.keys(ENV_NAMES).find((canonical) => process.env[ENV_NAMES[canonical]!] === table) ?? table;
const tableName = (table: string): string => process.env[ENV_NAMES[table] ?? ''] ?? table;
const sortKeyName = (table: string): string | undefined => TABLE_KEYS[canonicalTable(table)];

function logicalSort(pk: string, sk: string): string {
  if (sk !== 'META') return `${pk}#${sk}`;
  return pk.includes('#') ? pk.slice(pk.indexOf('#') + 1) : pk;
}
function physicalKey(table: string, logical: Record<string, unknown>): Record<string, unknown> {
  const tenantId = currentTenantId() ?? (typeof logical.tenantId === 'string' ? logical.tenantId : undefined) ?? requireTenantId();
  const sortName = sortKeyName(table);
  if (!sortName) throw new Error(`Missing tenant key mapping for ${table}`);
  return { tenantId, [sortName]: logicalSort(String(logical.PK), String(logical.SK)) };
}

function isGlobalIndex(table: string, attr: string, value: unknown): boolean {
  if (table === tableName(tables.users) && attr === 'GSI1PK') return true;
  if ((table === tableName(tables.emailAccounts) || table === tableName(tables.calendarAccounts)) && attr === 'GSI2PK') return true;
  return table === tableName(tables.emailDrafts) && attr === 'GSI2PK' && value === 'DRAFT#SCHEDULED';
}
function tenantPrefix(tenantId: string, value: string): string {
  return value.startsWith(`TENANT#${tenantId}#`) ? value : `TENANT#${tenantId}#${value}`;
}
function itemWithTenant(table: string, source: Record<string, unknown>): Record<string, unknown> {
  const tenantId = currentTenantId() ?? (typeof source.tenantId === 'string' ? source.tenantId : undefined) ?? requireTenantId();
  if (source.tenantId && source.tenantId !== tenantId) throw new Error('Cross-tenant write rejected');
  const item: Record<string, unknown> = { ...source, tenantId };
  if (typeof source.PK === 'string' && typeof source.SK === 'string') {
    const sortName = sortKeyName(table);
    if (!sortName) throw new Error(`Missing tenant key mapping for ${table}`);
    item[sortName] = logicalSort(source.PK, source.SK);
    item.GSI6PK = `TENANT#${tenantId}#${source.PK}`;
    item.GSI6SK = source.SK;
  }
  for (const attr of ['GSI1PK', 'GSI2PK', 'GSI3PK', 'GSI4PK', 'GSI5PK']) {
    if (typeof item[attr] === 'string' && !isGlobalIndex(table, attr, item[attr])) item[attr] = tenantPrefix(tenantId, item[attr]);
  }
  return item;
}

function updateWithTenant(table: string, source: Record<string, unknown>): Record<string, unknown> {
  const out = { ...source };
  if (!out.Key || typeof out.Key !== 'object' || !('PK' in (out.Key as object))) return out;
  const key = out.Key as Record<string, unknown>;
  const tenantId = requireTenantId();
  const logicalPk = String(key.PK); const logicalSk = String(key.SK);
  const names = { ...((out.ExpressionAttributeNames ?? {}) as Record<string, string>) };
  const values = { ...((out.ExpressionAttributeValues ?? {}) as Record<string, unknown>) };
  Object.assign(names, { '#tenantLegacyPk': 'PK', '#tenantLegacySk': 'SK', '#tenantGsi6Pk': 'GSI6PK', '#tenantGsi6Sk': 'GSI6SK' });
  Object.assign(values, { ':tenantLegacyPk': logicalPk, ':tenantLegacySk': logicalSk, ':tenantGsi6Pk': `TENANT#${tenantId}#${logicalPk}`, ':tenantGsi6Sk': logicalSk });
  const setClause = '#tenantLegacyPk = :tenantLegacyPk, #tenantLegacySk = :tenantLegacySk, #tenantGsi6Pk = :tenantGsi6Pk, #tenantGsi6Sk = :tenantGsi6Sk';
  let expression = String(out.UpdateExpression ?? '');
  if (/^SET\s/i.test(expression)) {
    const nextClause = expression.match(/\s+(?:REMOVE|ADD|DELETE)\s+/i);
    if (nextClause?.index !== undefined) expression = `${expression.slice(0, nextClause.index)}, ${setClause}${expression.slice(nextClause.index)}`;
    else expression = `${expression}, ${setClause}`;
  } else expression = `SET ${setClause} ${expression}`;
  out.UpdateExpression = expression;
  out.ExpressionAttributeNames = names;
  out.ExpressionAttributeValues = values;
  return out;
}

function transformQuery(input: Record<string, unknown>, table: string): void {
  const tenantId = currentTenantId();
  const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
  const values = (input.ExpressionAttributeValues ?? {}) as Record<string, unknown>;
  input.ExpressionAttributeNames = names;
  input.ExpressionAttributeValues = values;
  if (input.IndexName) {
    const idx = String(input.IndexName);
    const pkAlias = Object.entries(names).find(([, attr]) => attr === `${idx}PK`)?.[0] ?? `${idx}PK`;
    if (tenantId && String(input.KeyConditionExpression).includes(pkAlias) && !isGlobalIndex(table, `${idx}PK`, values[':pk'] ?? values[':p'])) {
      const valueKey = Object.keys(values).find((k) => k === ':pk' || k === ':p');
      if (valueKey && typeof values[valueKey] === 'string') values[valueKey] = tenantPrefix(tenantId, values[valueKey] as string);
    }
    return;
  }
  if (!tenantId) return;
  const pkAlias = Object.entries(names).find(([, attr]) => attr === 'PK')?.[0] ?? (String(input.KeyConditionExpression).includes('PK') ? 'PK' : undefined);
  if (!pkAlias) return;
  const pkKey = String(input.KeyConditionExpression).match(new RegExp(`${pkAlias}\\s*=\\s*(:[A-Za-z0-9_]+)`))?.[1];
  if (!pkKey) return;
  const originalNames = { ...names };
  const originalExpression = String(input.KeyConditionExpression);
  input.IndexName = 'GSI6';
  input.ExpressionAttributeNames = { '#tenantPk': 'GSI6PK', '#tenantSk': 'GSI6SK' };
  const newValues: Record<string, unknown> = { ':tenantPk': tenantPrefix(tenantId, String(values[pkKey])) };
  let rewritten = '#tenantPk = :tenantPk';
  const begins = originalExpression.match(/begins_with\((?:#sk|SK),\s*(:[A-Za-z0-9_]+)\)/);
  const between = originalExpression.match(/(?:#sk|SK)\s+BETWEEN\s+(:[A-Za-z0-9_]+)\s+AND\s+(:[A-Za-z0-9_]+)/);
  const equals = originalExpression.match(/(?:#sk|SK)\s*=\s*(:[A-Za-z0-9_]+)/);
  if (begins) rewritten += ' AND begins_with(#tenantSk, :tenantSkBegins)';
  else if (between) rewritten += ' AND #tenantSk BETWEEN :tenantSkA AND :tenantSkB';
  else if (equals) rewritten += ' AND #tenantSk = :tenantSkEquals';
  if (begins) newValues[':tenantSkBegins'] = values[begins[1]!];
  if (between) { newValues[':tenantSkA'] = values[between[1]!]; newValues[':tenantSkB'] = values[between[2]!]; }
  if (equals) newValues[':tenantSkEquals'] = values[equals[1]!];
  input.KeyConditionExpression = rewritten;
  input.ExpressionAttributeValues = newValues;
  void originalNames;
}

function transform(input: Record<string, unknown>): Record<string, unknown> {
  const out = { ...input };
  const table = tableName(String(out.TableName ?? ''));
  if (out.Key && typeof out.Key === 'object' && 'PK' in (out.Key as object)) out.Key = physicalKey(table, out.Key as Record<string, unknown>);
  if (out.Item && typeof out.Item === 'object') out.Item = itemWithTenant(table, out.Item as Record<string, unknown>);
  if (out.RequestItems && typeof out.RequestItems === 'object') {
    out.RequestItems = Object.fromEntries(Object.entries(out.RequestItems as Record<string, { Keys?: Record<string, unknown>[] }>).map(([t, req]) => [t, { ...req, Keys: req.Keys?.map((k) => physicalKey(tableName(t), k)) }]));
  }
  if (Array.isArray(out.TransactItems)) out.TransactItems = (out.TransactItems as Record<string, Record<string, unknown>>[]).map((entry) => {
    const operation = Object.keys(entry)[0]!; const params = entry[operation]!; const target = tableName(String(params.TableName ?? ''));
    let itemParams: Record<string, unknown> = { ...params,
      ...(params.Key && typeof params.Key === 'object' && 'PK' in (params.Key as object) ? { Key: physicalKey(target, params.Key as Record<string, unknown>) } : {}),
      ...(params.Item && typeof params.Item === 'object' ? { Item: itemWithTenant(target, params.Item as Record<string, unknown>) } : {}),
    };
    if (operation === 'Update') itemParams = updateWithTenant(target, { ...params, Key: (entry[operation]!.Key as Record<string, unknown>) });
    if (operation === 'Update' && params.Key && typeof params.Key === 'object') itemParams.Key = physicalKey(target, params.Key as Record<string, unknown>);
    return { [operation]: itemParams };
  });
  if (out.UpdateExpression && out.Key && typeof out.Key === 'object' && input.Key && typeof input.Key === 'object' && 'PK' in (input.Key as object)) {
    Object.assign(out, updateWithTenant(table, input));
    out.Key = physicalKey(table, input.Key as Record<string, unknown>);
  }
  const rewriteGsiValues = (target: Record<string, unknown>, targetTable: string) => {
    const tenantId = currentTenantId();
    if (!tenantId || !target.ExpressionAttributeNames || !target.ExpressionAttributeValues) return;
    const names = target.ExpressionAttributeNames as Record<string, string>;
    const values = target.ExpressionAttributeValues as Record<string, unknown>;
    for (const [alias, attr] of Object.entries(names)) {
      if (!/^GSI[1-5]PK$/.test(attr)) continue;
      const valueAlias = Object.keys(values).find((key) => new RegExp(`${alias}\\s*=\\s*${key.replace(':', ':')}(?:\\s|$)`).test(String(target.UpdateExpression ?? '')));
      if (valueAlias && typeof values[valueAlias] === 'string' && !isGlobalIndex(targetTable, attr, values[valueAlias])) values[valueAlias] = tenantPrefix(tenantId, values[valueAlias] as string);
    }
  };
  rewriteGsiValues(out, table);
  if (Array.isArray(out.TransactItems)) for (const entry of out.TransactItems as Record<string, Record<string, unknown>>[]) {
    const params = entry[Object.keys(entry)[0]!]!;
    rewriteGsiValues(params, tableName(String(params.TableName ?? '')));
  }
  if (out.KeyConditionExpression) transformQuery(out, table);
  if (out.ExclusiveStartKey && typeof out.ExclusiveStartKey === 'object' && 'PK' in (out.ExclusiveStartKey as object)) {
    const old = out.ExclusiveStartKey as Record<string, unknown>;
    const exclusiveStartKey: Record<string, unknown> = {
      ...physicalKey(table, old),
      ...Object.fromEntries(Object.entries(old).filter(([k]) => /^GSI[1-5](PK|SK)$/.test(k))),
    };
    if (out.IndexName === 'GSI6') {
      exclusiveStartKey.GSI6PK = old.GSI6PK ?? `TENANT#${String(old.tenantId)}#${String(old.PK)}`;
      exclusiveStartKey.GSI6SK = old.GSI6SK ?? old.SK;
    }
    out.ExclusiveStartKey = exclusiveStartKey;
  }
  return out;
}

export const doc = new Proxy(rawDoc, {
  get(target, prop, receiver) {
    if (prop !== 'send') return Reflect.get(target, prop, receiver);
    return ((command: { input: Record<string, unknown>; constructor: new (input: Record<string, unknown>) => unknown }, ...args: unknown[]) =>
      (target.send as (cmd: unknown, ...rest: unknown[]) => Promise<unknown>)(new command.constructor(transform(command.input)), ...args)) as unknown as typeof rawDoc.send;
  },
});

export function tableForEntityKey(pk: string): string {
  if (pk.startsWith('CONTACT#') || pk.startsWith('UNIQ#EMAIL#')) return tables.contacts;
  if (pk.startsWith('ORG#')) return tables.organizations;
  if (pk.startsWith('LEAD#')) return tables.leads;
  if (pk.startsWith('DEAL#')) return tables.deals;
  if (pk.startsWith('ACT#')) return tables.activities;
  if (pk.startsWith('NOTE#')) return tables.notes;
  if (pk.startsWith('FILE#')) return tables.files;
  if (pk.startsWith('USER#')) return tables.users;
  if (pk.startsWith('PIPELINE#')) return tables.pipelines;
  if (pk.startsWith('PRODUCT#')) return tables.products;
  if (pk.startsWith('PROJECT#')) return tables.projects;
  if (pk.startsWith('CANVAS#')) return tables.canvases;
  if (pk.startsWith('THREAD#')) return tables.emailThreads;
  if (pk.startsWith('MMAP#') || pk.startsWith('TMAP#')) return tables.emailMessages;
  if (pk.startsWith('DRAFT#')) return tables.emailDrafts;
  if (pk.startsWith('SCHED#')) return tables.schedulingLinks;
  if (pk.startsWith('EMAILACCOUNT#')) return tables.emailAccounts;
  if (pk.startsWith('CALENDARACCOUNT#') || pk.startsWith('EXT#')) return tables.calendarAccounts;
  if (pk.startsWith('TEMPLATE#')) return tables.emailTemplates;
  if (pk.startsWith('CANVASFOLDER#')) return tables.canvases;
  if (pk.startsWith('CONFIG#')) return tables.settings;
  if (pk.startsWith('IMPORT#')) return tables.imports;
  throw new Error(`No DynamoDB table configured for key: ${pk}`);
}
