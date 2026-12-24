import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp } from './primitives';

export const ImportJob = z.object({
  id: Id,
  fileName: z.string(),
  s3Key: z.string(),
  status: z.enum(['pending', 'running', 'done', 'failed']),
  total: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errors: z.array(z.object({ row: z.number(), message: z.string() })).max(100),
  createdBy: Id,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export const CreateImportInput = z.object({ fileName: z.string().min(1).max(200).default('contacts.csv'), defaultChannelId: Id.nullable().default(null) });
export type ImportJob = z.infer<typeof ImportJob>;
export type StoredImportJob = ImportJob & DynamoPrimaryKey;
