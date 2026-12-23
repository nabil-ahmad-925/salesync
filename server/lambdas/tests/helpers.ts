import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, type CreateTableCommandInput } from '@aws-sdk/client-dynamodb';
import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { roleRepo, userRepo } from '../src/shared/db/repos';
import { SYSTEM_ROLES } from '../src/shared/types/permissions';
import { newId, nowIso } from '../src/shared/db/util';
import { clearPermissionCache } from '../src/shared/http/permissions';
import type { ApiEvent } from '../src/shared/http/router';
import type { User } from '../src/shared/types/user';
import { scanAll } from './scan';

const raw = new DynamoDBClient({ endpoint: process.env.DYNAMODB_ENDPOINT, region: 'us-east-1' });
const suffix = () => Math.random().toString(36).slice(2, 8);
let names: string[] = [];

const gsi = (n: number) => ({
  IndexName: `GSI${n}`, KeySchema: [{ AttributeName: `GSI${n}PK`, KeyType: 'HASH' as const }, { AttributeName: `GSI${n}SK`, KeyType: 'RANGE' as const }],
  Projection: { ProjectionType: 'ALL' as const },
});
const keySchema = [{ AttributeName: 'PK', KeyType: 'HASH' as const }, { AttributeName: 'SK', KeyType: 'RANGE' as const }];

                                                                                                   
export async function createTables(): Promise<void> {
  const s = suffix();
  process.env.CORE_TABLE = `core-${s}`; process.env.EVENTS_TABLE = `events-${s}`; process.env.STATS_TABLE = `stats-${s}`;
  const attrs = (keys: string[]) => keys.map((k) => ({ AttributeName: k, AttributeType: 'S' as const }));
  const core: CreateTableCommandInput = {
    TableName: process.env.CORE_TABLE, BillingMode: 'PAY_PER_REQUEST', KeySchema: keySchema,
    AttributeDefinitions: attrs(['PK', 'SK', ...[1, 2, 3, 4, 5].flatMap((n) => [`GSI${n}PK`, `GSI${n}SK`])]), GlobalSecondaryIndexes: [1, 2, 3, 4, 5].map(gsi),
  };
  const plain = (name: string): CreateTableCommandInput => ({ TableName: name, BillingMode: 'PAY_PER_REQUEST', KeySchema: keySchema, AttributeDefinitions: attrs(['PK', 'SK']) });
  names = [process.env.CORE_TABLE, process.env.EVENTS_TABLE, process.env.STATS_TABLE];
  for (const t of [core, plain(process.env.EVENTS_TABLE), plain(process.env.STATS_TABLE)]) await raw.send(new CreateTableCommand(t));
  clearPermissionCache();
}
export async function dropTables(): Promise<void> { for (const n of names) await raw.send(new DeleteTableCommand({ TableName: n })).catch(() => undefined); }

export interface TestUser { user: User; roleId: string }
const roleIds = new Map<string, string>();
                                                                                       
export async function makeUser(roleName: keyof typeof SYSTEM_ROLES, name = roleName): Promise<TestUser> {
  if (roleIds.size === 0 || !(await roleRepo.get([...roleIds.values()][0]!))) {
    roleIds.clear();
    for (const [n, permissions] of Object.entries(SYSTEM_ROLES)) {
      const id = newId(); const now = nowIso();
      await roleRepo.create({ id, name: n, permissions, isSystem: true, createdAt: now, updatedAt: now, createdBy: id, deletedAt: null });
      roleIds.set(n, id);
    }
  }
  const id = newId(); const now = nowIso();
  const user: User = { id, email: `${name}-${id.slice(-4).toLowerCase()}@test.dev`, name: String(name), roleId: roleIds.get(roleName)!, isActive: true, avatarUrl: null, timezone: 'UTC', lastLoginAt: now, createdAt: now, updatedAt: now, createdBy: id, deletedAt: null };
  await userRepo.create(user);
  return { user, roleId: user.roleId };
}

export interface CallResult<T = any> { status: number; body: T }
type Handler = (e: ApiEvent) => Promise<APIGatewayProxyStructuredResultV2>;
export async function call<T = any>(handler: Handler, as: TestUser, method: string, path: string, body?: unknown, query: Record<string, string> = {}): Promise<CallResult<T>> {
  const qs = new URLSearchParams(query).toString();
  const event = {
    version: '2.0', routeKey: '$default', rawPath: `/api/v1${path}`, rawQueryString: qs, headers: {}, queryStringParameters: Object.keys(query).length ? query : undefined,
    requestContext: { http: { method, path: `/api/v1${path}` }, authorizer: { lambda: { userId: as.user.id, roleId: as.roleId, email: as.user.email } } },
    body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false,
  } as unknown as ApiEvent;
  const res = await handler(event);
  return { status: res.statusCode ?? 0, body: (res.body ? JSON.parse(res.body) : undefined) as T };
}
export { scanAll };
