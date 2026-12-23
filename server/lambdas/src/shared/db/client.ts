import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
  { marshallOptions: { removeUndefinedValues: true } },
);

                                                                      
export const tables = {
  get core() { return process.env.CORE_TABLE ?? 'salesync-core'; },
  get events() { return process.env.EVENTS_TABLE ?? 'salesync-events'; },
  get stats() { return process.env.STATS_TABLE ?? 'salesync-stats'; },
};
