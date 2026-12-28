import type { DynamoDBStreamEvent } from 'aws-lambda';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../../shared/db/client';
import { CrmEvent } from '../../shared/types/event';
import { metricsFor, statKeys } from '../../shared/domain/stats';
import { runWithTenant } from '../../shared/db/tenant-context';

const WEEK = 7 * 86_400;

   
                                                                                                  
                                                                                        
   
// DEDUP is always TransactItems[0]: a condition failure there, and only there, means this
// event/metric pair was already applied (replayed stream record or duplicate delivery), which
// is expected and must stay idempotent. Any other cancellation reason (a genuine condition
// failure on one of the counter updates, a throttling reason, etc.) is a real failure: it must
// be thrown so the stream event source sees a batch item failure and retries instead of the
// counts being silently dropped.
export function isExpectedDedupCancellation(err: TransactionCanceledException): boolean {
  const reasons = err.CancellationReasons ?? [];
  return reasons[0]?.Code === 'ConditionalCheckFailed' && reasons.slice(1).every((r) => !r.Code || r.Code === 'None');
}

export async function applyEvent(e: CrmEvent): Promise<number> {
  const date = e.at.slice(0, 10);
  let applied = 0;
  for (const hit of metricsFor(e)) {
    const keys = statKeys(hit.metric, e.channelId, e.ownerId, e.pipelineId);
    try {
      await doc.send(new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: tables.stats, Item: { PK: `DEDUP#${e.id}#${hit.metric}`, SK: 'META', ttl: Math.floor(Date.now() / 1000) + WEEK }, ConditionExpression: 'attribute_not_exists(pk)' } },
          ...keys.map((pk) => ({
            Update: {
              TableName: tables.stats, Key: { PK: pk, SK: date },
              UpdateExpression: 'ADD #c :one, #v :v', ExpressionAttributeNames: { '#c': 'count', '#v': 'valueSum' }, ExpressionAttributeValues: { ':one': 1, ':v': hit.valueSum },
            },
          })),
        ],
      }));
      applied++;
    } catch (err) {
      if (!(err instanceof TransactionCanceledException) || !isExpectedDedupCancellation(err)) throw err;
    }
  }
  return applied;
}

export const handler = async (event: DynamoDBStreamEvent): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> => {
  const failures: { itemIdentifier: string }[] = [];
  for (const rec of event.Records) {
    if (rec.eventName !== 'INSERT' || !rec.dynamodb?.NewImage) continue;
    try {
      const raw = unmarshall(rec.dynamodb.NewImage as never);
      await runWithTenant(String(raw.tenantId), () => applyEvent(CrmEvent.parse(raw)));
    } catch (err) {
      console.error('aggregator failed', rec.eventID, err);
      if (rec.dynamodb.SequenceNumber) failures.push({ itemIdentifier: rec.dynamodb.SequenceNumber });
    }
  }
  return { batchItemFailures: failures };
};
