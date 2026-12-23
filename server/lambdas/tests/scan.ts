import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { doc } from '../src/shared/db/client';

export async function scanAll(table: string): Promise<Record<string, any>[]> {
  const out: Record<string, any>[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await doc.send(new ScanCommand({ TableName: table, ExclusiveStartKey: start }));
    out.push(...(res.Items ?? [])); start = res.LastEvaluatedKey;
  } while (start);
  return out;
}
