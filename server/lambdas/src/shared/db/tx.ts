import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { doc, tables, tableForEntityKey } from './client';
import { conflict, HttpError } from '../http/errors';
import { newId, nowIso } from './util';
import type { CrmEvent } from '../types/event';

export type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

   
                                                                                         
                                                                            
   
export async function transact(items: TxItem[], onCancel?: (failedIndex: number) => HttpError | undefined): Promise<void> {
  if (items.length === 0) return;
  if (items.length > 100) throw new Error(`transaction too large: ${items.length} items`);
  try {
    await doc.send(new TransactWriteCommand({ TransactItems: items }));
  } catch (err) {
    if (err instanceof TransactionCanceledException) {
      const idx = (err.CancellationReasons ?? []).findIndex((r) => r.Code === 'ConditionalCheckFailed');
      if (idx >= 0) throw onCancel?.(idx) ?? conflict();
    }
    throw err;
  }
}

                                                                                                       
export function bump(pk: string, deltas: Record<string, number>, sk = 'META'): TxItem {
  const names: Record<string, string> = {};
  const values: Record<string, number> = {};
  const parts = Object.entries(deltas).filter(([, d]) => d !== 0).map(([field, d], i) => {
    names[`#f${i}`] = field; values[`:d${i}`] = d;
    return `#f${i} :d${i}`;
  });
  return {
    Update: {
      TableName: tableForEntityKey(pk), Key: { PK: pk, SK: sk },
      UpdateExpression: `ADD ${parts.join(', ')}`,
      ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeNames: names, ExpressionAttributeValues: values,
    },
  };
}

export type EventInput = Omit<CrmEvent, 'id' | 'at' | 'channelId' | 'ownerId' | 'pipelineId' | 'changes' | 'meta'> &
  Partial<Pick<CrmEvent, 'at' | 'channelId' | 'ownerId' | 'pipelineId' | 'changes' | 'meta'>>;

export function makeEvent(e: EventInput): CrmEvent {
  return { id: newId(), at: nowIso(), channelId: null, ownerId: null, pipelineId: null, changes: [], meta: {}, ...e };
}
                                                                                                        
export function eventItem(e: EventInput): TxItem {
  const ev = makeEvent(e);
  return {
    Put: {
      TableName: tables.events,
      Item: { PK: `ENT#${ev.entityType}#${ev.entityId}`, SK: `${ev.at}#${ev.id}`, ...ev },
    },
  };
}

                                              
export function diffChanges<T extends object>(before: T, after: T, fields: readonly (keyof T & string)[]): CrmEvent['changes'] {
  return fields
    .filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]))
    .map((f) => ({ field: f, from: before[f] ?? null, to: after[f] ?? null }));
}
