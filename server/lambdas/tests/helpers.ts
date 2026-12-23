import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, type CreateTableCommandInput } from '@aws-sdk/client-dynamodb';
import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { roleRepo, userRepo } from '../src/shared/db/repos';
import { SYSTEM_ROLES } from '../src/shared/types/permissions';
import { newId, nowIso } from '../src/shared/db/util';
import { clearPermissionCache } from '../src/shared/http/permissions';
import type { ApiEvent } from '../src/shared/http/router';
import type { User } from '../src/shared/types/user';
import { scanAll } from './scan';
import { runWithTenant } from '../src/shared/db/tenant-context';

const raw = new DynamoDBClient({ endpoint: process.env.DYNAMODB_ENDPOINT, region: 'us-east-1' });
const suffix = () => Math.random().toString(36).slice(2, 8);
let names: string[] = [];

const gsi = (n: number) => ({
  IndexName: `GSI${n}`, KeySchema: [{ AttributeName: `GSI${n}PK`, KeyType: 'HASH' as const }, { AttributeName: `GSI${n}SK`, KeyType: 'RANGE' as const }],
  Projection: { ProjectionType: 'ALL' as const },
});
const sortKeys: Record<string, string> = {
  organizations: 'organizationId', contacts: 'contactItemId', leads: 'leadId', deals: 'dealId', users: 'userId', activities: 'activityId',
  notes: 'noteItemId', files: 'fileId', settings: 'settingId', relationships: 'relationshipId', events: 'eventId', stats: 'statId',
  pipelines: 'pipelineId', products: 'productId', schedulingLinks: 'schedulingLinkId', emailAccounts: 'emailAccountId',
  calendarAccounts: 'calendarAccountId', emailThreads: 'emailThreadId', emailMessages: 'emailMessageId', emailDrafts: 'emailDraftId',
  emailTemplates: 'emailTemplateId', projects: 'projectItemId', projectTasks: 'projectTaskId', canvases: 'canvasItemId', imports: 'importId',
};

                                                                                                   
export async function createTables(): Promise<void> {
  const s = suffix();
  const attrs = (keys: string[]) => keys.map((k) => ({ AttributeName: k, AttributeType: 'S' as const }));
  const specs: [string, string, number[]][] = [
    ['ORGANIZATIONS_TABLE', 'organizations', [1, 2, 5, 6]], ['CONTACT_TABLE', 'contacts', [1, 2, 4, 5, 6]],
    ['LEADS_TABLE', 'leads', [1, 2, 4, 5, 6]], ['DEALS_TABLE', 'deals', [1, 2, 4, 5, 6]], ['USERS_TABLE', 'users', [1, 2, 6]],
    ['ACTIVITIES_TABLE', 'activities', [1, 2, 4, 6]], ['NOTES_TABLE', 'notes', [6]], ['FILES_TABLE', 'files', [6]],
    ['SETTINGS_TABLE', 'settings', [6]], ['RELATIONSHIPS_TABLE', 'relationships', [3, 6]], ['EVENTS_TABLE', 'events', [6]], ['STATS_TABLE', 'stats', [6]],
    ['PIPELINES_TABLE', 'pipelines', [2, 6]], ['PRODUCTS_TABLE', 'products', [2, 6]], ['SCHEDULING_LINKS_TABLE', 'schedulingLinks', [1, 2, 6]],
    ['EMAIL_ACCOUNTS_TABLE', 'emailAccounts', [1, 2, 6]], ['CALENDAR_ACCOUNTS_TABLE', 'calendarAccounts', [1, 2, 6]],
    ['EMAIL_THREADS_TABLE', 'emailThreads', [1, 4, 6]], ['EMAIL_MESSAGES_TABLE', 'emailMessages', [4, 6]], ['EMAIL_DRAFTS_TABLE', 'emailDrafts', [1, 2, 4, 6]],
    ['EMAIL_TEMPLATES_TABLE', 'emailTemplates', [2, 6]], ['PROJECTS_TABLE', 'projects', [4, 5, 6]], ['PROJECT_TASKS_TABLE', 'projectTasks', [6]], ['CANVASES_TABLE', 'canvases', [2, 4, 5, 6]],
    ['IMPORTS_TABLE', 'imports', [6]],
  ];
  const created: CreateTableCommandInput[] = [];
  names = [];
  for (const [envKey, name, indexes] of specs) {
    const tableName = `${name}-${s}`;
    process.env[envKey] = tableName;
    names.push(tableName);
    const indexDefinitions = indexes.flatMap((n) => [`GSI${n}PK`, `GSI${n}SK`]);
    created.push({
      TableName: tableName,
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [{ AttributeName: 'tenantId', KeyType: 'HASH' }, { AttributeName: sortKeys[name]!, KeyType: 'RANGE' }],
      AttributeDefinitions: attrs(['tenantId', sortKeys[name]!, ...indexDefinitions]),
      ...(indexes.length ? { GlobalSecondaryIndexes: indexes.map(gsi) } : {}),
    });
  }
  for (const t of created) await raw.send(new CreateTableCommand(t));
  clearPermissionCache();
}
export async function dropTables(): Promise<void> { for (const n of names) await raw.send(new DeleteTableCommand({ TableName: n })).catch(() => undefined); }

export interface TestUser { user: User; roleId: string }
const roleIds = new Map<string, string>();
                                                                                       
export async function makeUser(roleName: keyof typeof SYSTEM_ROLES, name = roleName): Promise<TestUser> {
  return runWithTenant('test-tenant', async () => {
  if (roleIds.size === 0 || !(await roleRepo.get([...roleIds.values()][0]!))) {
    roleIds.clear();
    for (const [n, permissions] of Object.entries(SYSTEM_ROLES)) {
      const id = newId(); const now = nowIso();
      await roleRepo.create({ id, name: n, permissions, isSystem: true, createdAt: now, updatedAt: now, createdBy: id, deletedAt: null });
      roleIds.set(n, id);
    }
  }
  const id = newId(); const now = nowIso();
  const user: User = { id, tenantId: 'test-tenant', email: `${name}-${id.slice(-4).toLowerCase()}@test.dev`, name: String(name), roleId: roleIds.get(roleName)!, isActive: true, avatarUrl: null, timezone: 'UTC', lastLoginAt: now, createdAt: now, updatedAt: now, createdBy: id, deletedAt: null };
  await userRepo.create(user);
  return { user, roleId: user.roleId };
  });
}

export interface CallResult<T = any> { status: number; body: T }
type Handler = (e: ApiEvent) => Promise<APIGatewayProxyStructuredResultV2>;
export async function call<T = any>(handler: Handler, as: TestUser, method: string, path: string, body?: unknown, query: Record<string, string> = {}): Promise<CallResult<T>> {
  const qs = new URLSearchParams(query).toString();
  const event = {
    version: '2.0', routeKey: '$default', rawPath: `/api/v1${path}`, rawQueryString: qs, headers: {}, queryStringParameters: Object.keys(query).length ? query : undefined,
    requestContext: { http: { method, path: `/api/v1${path}` }, authorizer: { lambda: { userId: as.user.id, tenantId: as.user.tenantId, roleId: as.roleId, email: as.user.email } } },
    body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false,
  } as unknown as ApiEvent;
  const res = await handler(event);
  return { status: res.statusCode ?? 0, body: (res.body ? JSON.parse(res.body) : undefined) as T };
}
export { scanAll };
