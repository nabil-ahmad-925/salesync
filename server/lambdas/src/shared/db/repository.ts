import { z } from 'zod';
import { GetCommand, PutCommand, QueryCommand, UpdateCommand, BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import { doc } from './client';
import { conflict, notFound } from '../http/errors';
import { decodeCursor, encodeCursor, nowIso } from './util';
import type { TxItem } from './tx';
import { currentTenantId } from './tenant-context';
import type { DynamoPrimaryKey } from '../types/primitives';

export interface IndexKeys {
  PK: string; SK: string;
  GSI1PK?: string; GSI1SK?: string;
  GSI2PK?: string; GSI2SK?: string;
  GSI3PK?: string; GSI3SK?: string;
  GSI4PK?: string; GSI4SK?: string;
  GSI5PK?: string; GSI5SK?: string;
  GSI6PK?: string; GSI6SK?: string;
}
type LogicalItem<T> = T & IndexKeys & { entityType: string; schemaVersion: 1 };
/** Physical item shape returned by DynamoDB. Logical PK/SK never persist. */
export type StoredItem<T> = T & DynamoPrimaryKey & { tenantId: string; entityType: string; schemaVersion: 1 } &
  Partial<Record<'GSI1PK' | 'GSI1SK' | 'GSI2PK' | 'GSI2SK' | 'GSI3PK' | 'GSI3SK' | 'GSI4PK' | 'GSI4SK' | 'GSI5PK' | 'GSI5SK' | 'GSI6PK' | 'GSI6SK', string>>;
export type IndexName = 'GSI1' | 'GSI2' | 'GSI3' | 'GSI4' | 'GSI5';

const GSI_ATTRS = ['GSI1PK', 'GSI1SK', 'GSI2PK', 'GSI2SK', 'GSI3PK', 'GSI3SK', 'GSI4PK', 'GSI4SK', 'GSI5PK', 'GSI5SK'] as const;

export interface Page<T> { items: T[]; nextCursor?: string }
export interface QueryOpts<T> {
  index?: IndexName;
  pk: string;
  skBegins?: string;
  skBetween?: [string, string];
  forward?: boolean;
  limit?: number;
  cursor?: string;
  filter?: (item: T) => boolean;
  maxPages?: number;
}

function exclusiveKey(index: IndexName | undefined, raw: Record<string, unknown>): Record<string, unknown> {
  const key: Record<string, unknown> = { pk: raw.pk, sk: raw.sk };
  if (index) { key[`${index}PK`] = raw[`${index}PK`]; key[`${index}SK`] = raw[`${index}SK`]; }
  else { key.GSI6PK = raw.GSI6PK; key.GSI6SK = raw.GSI6SK; }
  return key;
}

                                                                                                             
export async function pagedQuery<T>(opts: QueryOpts<T>, parse: (raw: Record<string, unknown>) => T, table: string): Promise<Page<T>> {
  const limit = opts.limit ?? 50;
  const pkAttr = opts.index ? `${opts.index}PK` : 'PK';
  const skAttr = opts.index ? `${opts.index}SK` : 'SK';
  const names: Record<string, string> = { '#pk': pkAttr };
  const values: Record<string, unknown> = { ':pk': opts.pk };
  let cond = '#pk = :pk';
  if (opts.skBegins !== undefined) { names['#sk'] = skAttr; values[':sk'] = opts.skBegins; cond += ' AND begins_with(#sk, :sk)'; }
  if (opts.skBetween) { names['#sk'] = skAttr; values[':a'] = opts.skBetween[0]; values[':b'] = opts.skBetween[1]; cond += ' AND #sk BETWEEN :a AND :b'; }

  const out: T[] = [];
  let start = decodeCursor(opts.cursor);
  const maxPages = opts.maxPages ?? 40;
  for (let page = 0; page < maxPages; page++) {
    const res = await doc.send(new QueryCommand({
      TableName: table, IndexName: opts.index, KeyConditionExpression: cond,
      ExpressionAttributeNames: names, ExpressionAttributeValues: values,
      ScanIndexForward: opts.forward ?? true, ExclusiveStartKey: start,
      Limit: opts.filter ? 100 : limit - out.length,
    }));
    for (const raw of res.Items ?? []) {
      const item = parse(raw);
      if (opts.filter && !opts.filter(item)) continue;
      out.push(item);
      if (out.length >= limit) return { items: out, nextCursor: encodeCursor(exclusiveKey(opts.index, raw)) };
    }
    if (!res.LastEvaluatedKey) return { items: out };
    start = res.LastEvaluatedKey;
  }
  return { items: out, nextCursor: encodeCursor(start) };
}

export interface RepoConfig<S extends z.ZodTypeAny> {
  entityType: string;
  schema: S;
  metaKey: (id: string) => { PK: string; SK: string };
  keys: (entity: z.infer<S>) => IndexKeys;
  table: () => string;
}

export function createRepository<S extends z.ZodType<{ id: string }>>(cfg: RepoConfig<S>) {
  type T = z.infer<S>;
  const table = cfg.table;
  const parse = (raw: Record<string, unknown>): T => Object.assign(cfg.schema.parse(raw), { tenantId: raw.tenantId }) as T;
  const isDeleted = (e: unknown): boolean => !!(e as { deletedAt?: string | null }).deletedAt;

  const repo = {
    entityType: cfg.entityType,
    parse,
    metaKey: cfg.metaKey,

    async get(id: string, opts: { includeDeleted?: boolean } = {}): Promise<T | null> {
      const res = await doc.send(new GetCommand({ TableName: table(), Key: cfg.metaKey(id) }));
      if (!res.Item) return null;
      const e = parse(res.Item);
      return !opts.includeDeleted && isDeleted(e) ? null : e;
    },
    async require(id: string, what = cfg.entityType.toLowerCase()): Promise<T> {
      const e = await repo.get(id);
      if (!e) throw notFound(what);
      return e;
    },
    async getMany(ids: string[]): Promise<T[]> {
      const unique = [...new Set(ids)];
      const out: T[] = [];
      for (let i = 0; i < unique.length; i += 100) {
        const res = await doc.send(new BatchGetCommand({
          RequestItems: { [table()]: { Keys: unique.slice(i, i + 100).map((id) => cfg.metaKey(id)) } },
        }));
        for (const raw of res.Responses?.[table()] ?? []) { const e = parse(raw); if (!isDeleted(e)) out.push(e); }
      }
      return out;
    },

    buildPut(entity: T, condition = 'attribute_not_exists(pk)'): TxItem {
      const valid = cfg.schema.parse(entity);
      const item: LogicalItem<T> = { ...valid, ...cfg.keys(valid), entityType: cfg.entityType, schemaVersion: 1 };
      return { Put: { TableName: table(), Item: item, ConditionExpression: condition } };
    },
    async create(entity: T): Promise<T> {
      const valid = cfg.schema.parse(entity);
      const item: LogicalItem<T> = { ...valid, ...cfg.keys(valid), entityType: cfg.entityType, schemaVersion: 1 };
      await doc.send(new PutCommand({ TableName: table(), Item: item, ConditionExpression: 'attribute_not_exists(pk)' }));
      return valid;
    },

       
                                                                                                             
                                                                                                   
       
    buildUpdate(existing: T, patch: Record<string, unknown>, opts: { expectedVersion?: number; condition?: { expr: string; values: Record<string, unknown> } } = {}): { item: TxItem; next: T } {
      const prev = existing as T & { version?: number };
      const versioned = typeof prev.version === 'number';
      if (versioned && opts.expectedVersion !== undefined && opts.expectedVersion !== prev.version) throw conflict();
      const next = cfg.schema.parse({
        ...existing, ...patch, updatedAt: nowIso(), ...(versioned ? { version: (prev.version as number) + 1 } : {}),
      }) as T & Record<string, unknown>;
      const fields = new Set([...Object.keys(patch), 'updatedAt', ...(versioned ? ['version'] : [])]);
      const keys = cfg.keys(next) as unknown as Record<string, unknown>;
      const names: Record<string, string> = {};
      const values: Record<string, unknown> = {};
      const sets: string[] = [];
      const removes: string[] = [];
      let i = 0;
      for (const f of fields) {
        if (f === 'id') continue;
        names[`#a${i}`] = f; values[`:v${i}`] = next[f]; sets.push(`#a${i} = :v${i}`); i++;
      }
      for (const attr of GSI_ATTRS) {
        if (keys[attr] !== undefined) { names[`#a${i}`] = attr; values[`:v${i}`] = keys[attr]; sets.push(`#a${i} = :v${i}`); i++; }
        else { names[`#a${i}`] = attr; removes.push(`#a${i}`); i++; }
      }
      let condition = 'attribute_exists(pk)';
      if (versioned) { names['#ver'] = 'version'; values[':ver'] = prev.version; condition += ' AND #ver = :ver'; }
      if (opts.condition) { condition += ` AND ${opts.condition.expr}`; Object.assign(values, opts.condition.values); }
      const item: TxItem = {
        Update: {
          TableName: table(), Key: cfg.metaKey(existing.id),
          UpdateExpression: `SET ${sets.join(', ')}${removes.length ? ` REMOVE ${removes.join(', ')}` : ''}`,
          ConditionExpression: condition, ExpressionAttributeNames: names, ExpressionAttributeValues: values,
        },
      };
      return { item, next };
    },
    async update(id: string, patch: Record<string, unknown>, opts: { expectedVersion?: number } = {}): Promise<T> {
      const existing = await repo.require(id);
      const { item, next } = repo.buildUpdate(existing, patch, opts);
      try {
        await doc.send(new UpdateCommand(item.Update as never));
      } catch (e) {
        if ((e as { name?: string }).name === 'ConditionalCheckFailedException') throw conflict();
        throw e;
      }
      return next;
    },

                                                                                            
    buildSoftDelete(existing: T): TxItem {
      const now = nowIso();
      const names: Record<string, string> = { '#d': 'deletedAt', '#u': 'updatedAt' };
      const removes = [...GSI_ATTRS, 'GSI6PK', 'GSI6SK'].map((a, i) => { names[`#g${i}`] = a; return `#g${i}`; });
      return {
        Update: {
          TableName: table(), Key: cfg.metaKey(existing.id),
          UpdateExpression: `SET #d = :now, #u = :now REMOVE ${removes.join(', ')}`,
          ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeNames: names, ExpressionAttributeValues: { ':now': now },
        },
      };
    },

                                                      
    query(opts: QueryOpts<T>): Promise<Page<T>> {
      const tenantId = currentTenantId();
      return pagedQuery({ ...opts, filter: (i) => !isDeleted(i) &&
        (!tenantId || (i as T & { tenantId?: string }).tenantId === tenantId) && (opts.filter ? opts.filter(i) : true) }, parse, table());
    },
                                                                                         
    async all(pk: string, opts: Partial<QueryOpts<T>> = {}): Promise<T[]> {
      const out: T[] = [];
      let cursor: string | undefined;
      do {
        const page = await repo.query({ ...opts, pk, limit: 100, cursor });
        out.push(...page.items); cursor = page.nextCursor;
      } while (cursor);
      return out;
    },
  };
  return repo;
}
export type Repository<S extends z.ZodType<{ id: string }>> = ReturnType<typeof createRepository<S>>;
