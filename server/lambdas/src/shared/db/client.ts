import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { currentTenantId, requireTenantId } from './tenant-context';

const rawDoc = DynamoDBDocumentClient.from(
  new DynamoDBClient(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
  { marshallOptions: { removeUndefinedValues: true } },
);

export const tables = {
  get tenants() { return process.env.TENANTS_TABLE ?? 'salesync-tenants'; },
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

const ENV_NAMES: Record<string, string> = {
  'salesync-tenants': 'TENANTS_TABLE',
  'salesync-organizations': 'ORGANIZATIONS_TABLE', 'salesync-contact': 'CONTACT_TABLE', 'salesync-leads': 'LEADS_TABLE',
  'salesync-deals': 'DEALS_TABLE', 'salesync-users': 'USERS_TABLE', 'salesync-activities': 'ACTIVITIES_TABLE',
  'salesync-notes': 'NOTES_TABLE', 'salesync-files': 'FILES_TABLE', 'salesync-settings': 'SETTINGS_TABLE',
  'salesync-relationships': 'RELATIONSHIPS_TABLE', 'salesync-events': 'EVENTS_TABLE', 'salesync-stats': 'STATS_TABLE',
  'salesync-pipelines': 'PIPELINES_TABLE', 'salesync-scheduling-links': 'SCHEDULING_LINKS_TABLE',
  'salesync-email-accounts': 'EMAIL_ACCOUNTS_TABLE', 'salesync-calendar-accounts': 'CALENDAR_ACCOUNTS_TABLE',
  'salesync-email-threads': 'EMAIL_THREADS_TABLE', 'salesync-email-messages': 'EMAIL_MESSAGES_TABLE',
  'salesync-email-drafts': 'EMAIL_DRAFTS_TABLE', 'salesync-email-templates': 'EMAIL_TEMPLATES_TABLE',
  'salesync-projects': 'PROJECTS_TABLE', 'salesync-project-tasks': 'PROJECT_TASKS_TABLE',
  'salesync-canvases': 'CANVASES_TABLE', 'salesync-imports': 'IMPORTS_TABLE',
};
const tableName = (table: string): string => process.env[ENV_NAMES[table] ?? ''] ?? table;

function logicalSort(pk: string, sk: string): string {
  return sk === 'META' ? pk : `${pk}#${sk}`;
}
function physicalKey(table: string, logical: Record<string, unknown>): Record<string, unknown> {
  const tenantId = currentTenantId() ?? (typeof logical.tenantId === 'string' ? logical.tenantId : undefined) ?? requireTenantId();
  void table;
  return { pk: `TENANT#${tenantId}`, sk: logicalSort(String(logical.PK), String(logical.SK)) };
}

function isGlobalIndex(table: string, attr: string, value: unknown): boolean {
  if (table === tableName(tables.users) && attr === 'GSI1PK') return true;
  if ((table === tableName(tables.emailAccounts) || table === tableName(tables.calendarAccounts)) && attr === 'GSI2PK') return true;
  if (table === tableName(tables.canvases) && attr === 'GSI2PK' && value === 'CANVAS#CLEANUP') return true; // deleted-canvas cleanup queue
  return table === tableName(tables.emailDrafts) && attr === 'GSI2PK' && value === 'DRAFT#SCHEDULED';
}
function tenantPrefix(tenantId: string, value: string): string {
  return value.startsWith(`TENANT#${tenantId}#`) ? value : `TENANT#${tenantId}#${value}`;
}
function itemWithTenant(table: string, source: Record<string, unknown>): Record<string, unknown> {
  const tenantId = currentTenantId() ?? (typeof source.tenantId === 'string' ? source.tenantId : undefined) ?? requireTenantId();
  if (source.tenantId && source.tenantId !== tenantId) throw new Error('Cross-tenant write rejected');
  const item: Record<string, unknown> = { ...source, tenantId, pk: `TENANT#${tenantId}` };
  if (typeof source.PK === 'string' && typeof source.SK === 'string') {
    item.sk = logicalSort(source.PK, source.SK);
    item.GSI6PK = `TENANT#${tenantId}#${source.PK}`;
    item.GSI6SK = source.SK;
  }
  delete item.PK;
  delete item.SK;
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
  let expression = String(out.UpdateExpression ?? '');
  const removeClause = expression.match(/\bREMOVE\b([\s\S]*?)(?=\b(?:ADD|DELETE)\b|$)/i)?.[1] ?? '';
  const removed = new Set(Object.entries(names).filter(([alias]) => removeClause.split(/[^#A-Za-z0-9_]+/).includes(alias)).map(([, attr]) => attr));
  const setClauses: string[] = [];
  if (!removed.has('GSI6PK')) { names['#tenantGsi6Pk'] = 'GSI6PK'; values[':tenantGsi6Pk'] = `TENANT#${tenantId}#${logicalPk}`; setClauses.push('#tenantGsi6Pk = :tenantGsi6Pk'); }
  if (!removed.has('GSI6SK')) { names['#tenantGsi6Sk'] = 'GSI6SK'; values[':tenantGsi6Sk'] = logicalSk; setClauses.push('#tenantGsi6Sk = :tenantGsi6Sk'); }
  if (setClauses.length) {
    const setClause = setClauses.join(', ');
    if (/^SET\s/i.test(expression)) {
      const nextClause = expression.match(/\s+(?:REMOVE|ADD|DELETE)\s+/i);
      if (nextClause?.index !== undefined) expression = `${expression.slice(0, nextClause.index)}, ${setClause}${expression.slice(nextClause.index)}`;
      else expression = `${expression}, ${setClause}`;
    } else expression = `SET ${setClause} ${expression}`;
  }
  out.UpdateExpression = expression;
  out.ExpressionAttributeNames = names;
  out.ExpressionAttributeValues = values;
  return out;
}

function transformQuery(input: Record<string, unknown>, table: string): void {
  const tenantId = currentTenantId();
  const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
  const values = (input.ExpressionAttributeValues ?? {}) as Record<string, unknown>;
  if (Object.keys(names).length) input.ExpressionAttributeNames = names;
  else delete input.ExpressionAttributeNames;
  if (Object.keys(values).length) input.ExpressionAttributeValues = values;
  else delete input.ExpressionAttributeValues;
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
  const originalExpression = String(input.KeyConditionExpression);
  input.IndexName = 'GSI6';
  const skAlias = Object.entries(names).find(([, attr]) => attr === 'SK')?.[0] ?? (originalExpression.includes('SK') ? 'SK' : undefined);
  const namesOutsideKeyCondition = `${String(input.FilterExpression ?? '')} ${String(input.ProjectionExpression ?? '')}`;
  const rewrittenNames: Record<string, string> = {};
  for (const [name, attr] of Object.entries(names)) {
    if (attr !== 'PK' && attr !== 'SK') rewrittenNames[name] = attr;
    else if (namesOutsideKeyCondition.includes(name)) rewrittenNames[name] = attr === 'PK' ? 'GSI6PK' : 'GSI6SK';
  }
  const nextAlias = (base: string, used: Set<string>) => {
    let candidate = base;
    let suffix = 1;
    while (used.has(candidate)) candidate = `${base}${suffix++}`;
    used.add(candidate);
    return candidate;
  };
  const sortPattern = skAlias?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const begins = sortPattern ? originalExpression.match(new RegExp(`begins_with\\(${sortPattern},\\s*(:[A-Za-z0-9_]+)\\)`)) : null;
  const between = sortPattern ? originalExpression.match(new RegExp(`${sortPattern}\\s+BETWEEN\\s+(:[A-Za-z0-9_]+)\\s+AND\\s+(:[A-Za-z0-9_]+)`)) : null;
  const equals = sortPattern ? originalExpression.match(new RegExp(`${sortPattern}\\s*=\\s*(:[A-Za-z0-9_]+)`)) : null;
  const usedNames = new Set(Object.keys(rewrittenNames));
  const tenantPkAlias = nextAlias('#tenantPk', usedNames);
  const tenantSkAlias = begins || between || equals ? nextAlias('#tenantSk', usedNames) : undefined;
  const tenantPkValue = nextAlias(':tenantPk', new Set(Object.keys(values)));
  rewrittenNames[tenantPkAlias] = 'GSI6PK';
  if (tenantSkAlias) rewrittenNames[tenantSkAlias] = 'GSI6SK';
  input.ExpressionAttributeNames = rewrittenNames;
  const newValues: Record<string, unknown> = { ...values, [tenantPkValue]: tenantPrefix(tenantId, String(values[pkKey])) };
  const valuesOutsideKeyCondition = `${String(input.FilterExpression ?? '')} ${String(input.ProjectionExpression ?? '')}`;
  for (const [key] of Object.entries(values)) {
    if (originalExpression.includes(key) && !valuesOutsideKeyCondition.includes(key)) delete newValues[key];
  }
  let rewritten = `${tenantPkAlias} = ${tenantPkValue}`;
  if (begins) rewritten += ` AND begins_with(${tenantSkAlias}, :tenantSkBegins)`;
  else if (between) rewritten += ` AND ${tenantSkAlias} BETWEEN :tenantSkA AND :tenantSkB`;
  else if (equals) rewritten += ` AND ${tenantSkAlias} = :tenantSkEquals`;
  if (begins) newValues[':tenantSkBegins'] = values[begins[1]!];
  if (between) { newValues[':tenantSkA'] = values[between[1]!]; newValues[':tenantSkB'] = values[between[2]!]; }
  if (equals) newValues[':tenantSkEquals'] = values[equals[1]!];
  input.KeyConditionExpression = rewritten;
  input.ExpressionAttributeValues = newValues;
}

function transform(input: Record<string, unknown>): Record<string, unknown> {
  const out = { ...input };
  const table = tableName(String(out.TableName ?? ''));
  if (out.Key && typeof out.Key === 'object' && 'PK' in (out.Key as object)) out.Key = physicalKey(table, out.Key as Record<string, unknown>);
  if (out.Item && typeof out.Item === 'object') out.Item = itemWithTenant(table, out.Item as Record<string, unknown>);
  if (out.RequestItems && typeof out.RequestItems === 'object') {
    type WriteRequest = {
      PutRequest?: { Item?: Record<string, unknown> };
      DeleteRequest?: { Key?: Record<string, unknown> };
    };
    out.RequestItems = Object.fromEntries(Object.entries(out.RequestItems as Record<string, {
      Keys?: Record<string, unknown>[];
      WriteRequests?: WriteRequest[];
    }>).map(([t, req]) => [t, {
      ...(req.Keys ? { Keys: req.Keys.map((k) => physicalKey(tableName(t), k)) } : {}),
      ...(req.WriteRequests ? { WriteRequests: req.WriteRequests.map((write) => ({
        ...(write.PutRequest?.Item ? { PutRequest: { Item: itemWithTenant(tableName(t), write.PutRequest.Item) } } : {}),
        ...(write.DeleteRequest?.Key ? { DeleteRequest: { Key: physicalKey(tableName(t), write.DeleteRequest.Key) } } : {}),
      })) } : {}),
    }]));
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
      const valueAlias = Object.keys(values).find((key) => new RegExp(`${alias}\\s*=\\s*${key}(?=,|\\s|$)`).test(String(target.UpdateExpression ?? '')));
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
  const rewritePrimaryKeyExpressions = (target: Record<string, unknown>, fields: string[]) => {
    const names = target.ExpressionAttributeNames as Record<string, string> | undefined;
    if (names) for (const [alias, attr] of Object.entries(names)) {
      if (attr === 'PK') names[alias] = 'pk';
      else if (attr === 'SK') names[alias] = 'sk';
    }
    for (const field of fields) {
      if (typeof target[field] === 'string') target[field] = (target[field] as string).replace(/\bPK\b/g, 'pk').replace(/\bSK\b/g, 'sk');
    }
  };
  rewritePrimaryKeyExpressions(out, ['ConditionExpression', 'FilterExpression', 'ProjectionExpression', 'UpdateExpression', 'KeyConditionExpression']);
  if (Array.isArray(out.TransactItems)) for (const entry of out.TransactItems as Record<string, Record<string, unknown>>[]) {
    const params = entry[Object.keys(entry)[0]!]!;
    rewritePrimaryKeyExpressions(params, ['ConditionExpression', 'UpdateExpression']);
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
  if (pk.startsWith('PROJECT#')) return tables.projects;
  if (pk.startsWith('PTASK#')) return tables.projectTasks;
  if (pk.startsWith('CANVAS#')) return tables.canvases;
  if (pk.startsWith('THREAD#')) return tables.emailThreads;
  if (pk.startsWith('MMAP#') || pk.startsWith('TMAP#') || pk.startsWith('MSGA#')) return tables.emailMessages;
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
