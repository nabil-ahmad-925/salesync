import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { doc, tables } from '../db/client';
import { nowIso } from '../db/util';
import { CrmEvent } from '../types/event';
import { metricsFor, statKeys } from './stats';

/*
 * Sample data: a new company starts with a few example records ("[Sample] ...") on every main screen, so its people can see
 * how Salesync looks with data in it. A company admin removes them all with one button.
 *
 * One small item per company in the settings table (CONFIG#SAMPLE / STATE) records where that stands and which records are samples.
 * Only companies made with "Create company" get one (POST /tenants writes status "pending"); the platform's own company never does.
 *
 *   pending  -> seeding  -> ready  -> clearing -> cleared
 *
 * Seeding starts the first time anyone in the company opens Salesync (GET /sample-data), runs as the company's first admin,
 * and goes through the same API code as a person would, so counters, links and Insights come out exactly as for real records.
 */

export type SampleStatus = 'pending' | 'seeding' | 'ready' | 'clearing' | 'cleared';
export type SampleKind = 'organization' | 'contact' | 'lead' | 'deal' | 'activity' | 'note' | 'project' | 'project_task';
export interface SampleRecord { kind: SampleKind; id: string }
export interface SampleState { status: SampleStatus; records: SampleRecord[]; changedAt: string }

const KEY = { PK: 'CONFIG#SAMPLE', SK: 'STATE' };
/** A seed or clear that stopped part way (the Lambda timed out) may be taken over after this long. */
export const STALE_MS = 2 * 60_000;

export async function getSampleState(): Promise<SampleState | null> {
  const r = await doc.send(new GetCommand({ TableName: tables.settings, Key: KEY }));
  if (!r.Item) return null;
  return { status: r.Item.status as SampleStatus, records: (r.Item.records as SampleRecord[] | undefined) ?? [], changedAt: String(r.Item.changedAt) };
}

/** Called once by POST /tenants for a new company. */
export async function markSamplePending(): Promise<void> {
  await doc.send(new PutCommand({ TableName: tables.settings, Item: { ...KEY, status: 'pending', records: [], changedAt: nowIso() }, ConditionExpression: 'attribute_not_exists(pk)' }))
    .catch((e: { name?: string }) => { if (e.name !== 'ConditionalCheckFailedException') throw e; });
}

/** Moves the state on only if it is still `from` (and, when given, last changed before `staleBefore`). False when someone else got there first. */
export async function moveSampleState(from: SampleStatus, to: SampleStatus, staleBefore?: string): Promise<boolean> {
  try {
    await doc.send(new UpdateCommand({
      TableName: tables.settings, Key: KEY,
      UpdateExpression: 'SET #s = :to, changedAt = :now',
      ConditionExpression: `#s = :from${staleBefore ? ' AND changedAt < :stale' : ''}`,
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':to': to, ':from': from, ':now': nowIso(), ...(staleBefore ? { ':stale': staleBefore } : {}) },
    }));
    return true;
  } catch (e) {
    if ((e as { name?: string }).name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}

/** Written straight after each record is made, so a seed that stops part way still leaves every sample it made removable. */
export async function addSampleRecord(rec: SampleRecord): Promise<void> {
  await doc.send(new UpdateCommand({
    TableName: tables.settings, Key: KEY,
    UpdateExpression: 'SET records = list_append(if_not_exists(records, :empty), :r), changedAt = :now',
    ExpressionAttributeValues: { ':r': [rec], ':empty': [], ':now': nowIso() },
  }));
}

/*
 * Insights counts come from events, added up by the aggregator as they are written. Deleting a record does not take its counts back
 * (a deal that was really won stays won in last month's numbers), so clearing samples takes back their counts here, once per event:
 * an UNDO marker makes a repeated clear skip what it already took back.
 */
const EVENT_TYPE: Partial<Record<SampleKind, string>> = { contact: 'contact', lead: 'lead', deal: 'deal', activity: 'activity' };

export async function revertSampleStats(records: SampleRecord[]): Promise<number> {
  let reverted = 0;
  for (const rec of records) {
    const type = EVENT_TYPE[rec.kind];
    if (!type) continue;
    const res = await doc.send(new QueryCommand({ TableName: tables.events, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `ENT#${type}#${rec.id}` } }));
    for (const raw of res.Items ?? []) {
      const parsed = CrmEvent.safeParse(raw);
      if (!parsed.success) continue;
      const e = parsed.data;
      for (const hit of metricsFor(e)) {
        const delta = -(hit.delta ?? 1);
        try {
          await doc.send(new TransactWriteCommand({
            TransactItems: [
              { Put: { TableName: tables.stats, Item: { PK: `UNDO#${e.id}#${hit.metric}`, SK: 'META' }, ConditionExpression: 'attribute_not_exists(pk)' } },
              ...statKeys(hit.metric, e.channelId, e.ownerId, e.pipelineId).map((pk) => ({
                Update: {
                  TableName: tables.stats, Key: { PK: pk, SK: e.at.slice(0, 10) },
                  UpdateExpression: 'ADD #c :d, #v :v', ExpressionAttributeNames: { '#c': 'count', '#v': 'valueSum' }, ExpressionAttributeValues: { ':d': delta, ':v': -hit.valueSum },
                },
              })),
            ],
          }));
          reverted++;
        } catch (err) {
          const already = err instanceof TransactionCanceledException && err.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';
          if (!already) throw err;
        }
      }
    }
  }
  return reverted;
}
