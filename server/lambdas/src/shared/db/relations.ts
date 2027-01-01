import { doc, tables } from './client';
import { pagedQuery } from './repository';
import type { TxItem } from './tx';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';

export type ParentType = 'CONTACT' | 'ORG' | 'LEAD' | 'DEAL';
export interface Parent { type: ParentType; id: string }

const relSk = (p: Parent) => `REL#${p.type}#${p.id}`;

export function relPut(childPk: string, parent: Parent): TxItem {
  return {
    Put: {
      TableName: tables.relationships,
      Item: { PK: childPk, SK: relSk(parent), GSI3PK: relSk(parent), GSI3SK: childPk, entityType: 'Relation', schemaVersion: 1 },
    },
  };
}
export const relDelete = (childPk: string, parent: Parent): TxItem => ({ Delete: { TableName: tables.relationships, Key: { PK: childPk, SK: relSk(parent) } } });
export const relPuts = (childPk: string, parents: Parent[]): TxItem[] => dedupe(parents).map((p) => relPut(childPk, p));

function dedupe(parents: Parent[]): Parent[] {
  const seen = new Set<string>();
  return parents.filter((p) => { const k = relSk(p); if (seen.has(k)) return false; seen.add(k); return true; });
}

export async function currentParents(childPk: string): Promise<Parent[]> {
  const res = await doc.send(new QueryCommand({
    TableName: tables.relationships, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :r)',
    ExpressionAttributeValues: { ':pk': childPk, ':r': 'REL#' },
  }));
  return (res.Items ?? []).map((i) => {
    const [, type, id] = String(i.GSI6SK).split('#');
    return { type: type as ParentType, id: id as string };
  });
}

export async function syncRelations(childPk: string, desired: Parent[]): Promise<TxItem[]> {
  const want = dedupe(desired);
  const have = await currentParents(childPk);
  const wantKeys = new Set(want.map(relSk));
  const haveKeys = new Set(have.map(relSk));
  return [
    ...want.filter((p) => !haveKeys.has(relSk(p))).map((p) => relPut(childPk, p)),
    ...have.filter((p) => !wantKeys.has(relSk(p))).map((p) => relDelete(childPk, p)),
  ];
}

/** One page of the records linked to a parent, newest first. A filter can leave few of each page, so more are read until this one is full. */
export async function linkedPage<T>(parent: Parent, childPrefix: string, opts: { limit: number; cursor?: string; filter: (item: T) => boolean }, load: (ids: string[]) => Promise<T[]>) {
  const items: T[] = []; let cursor = opts.cursor;
  for (let round = 0; round < 20; round++) {
    const ids = await listChildIds(parent, childPrefix, { limit: opts.limit - items.length, cursor, forward: false });
    items.push(...(await load(ids.items)).filter(opts.filter));
    cursor = ids.nextCursor;
    if (!cursor || items.length >= opts.limit) break;
  }
  return { items, nextCursor: cursor };
}

export async function listChildIds(parent: Parent, childPrefix: string, opts: { limit?: number; cursor?: string; forward?: boolean } = {}) {
  const page = await pagedQuery(
    { index: 'GSI3', pk: relSk(parent), skBegins: childPrefix, limit: opts.limit ?? 100, cursor: opts.cursor, forward: opts.forward },
    (raw) => String(raw.GSI3SK).split('#')[1] as string,
    tables.relationships,
  );
  return page;
}
