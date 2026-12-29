import { z } from 'zod';
import { Id, IsoTimestamp } from './primitives';

export const ImportKind = z.enum(['contact', 'lead']);
export const ImportJob = z.object({
  id: Id,
  kind: ImportKind.default('contact'),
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
export const CreateImportInput = z.object({
  kind: ImportKind.default('contact'),
  fileName: z.string().min(1).max(200).default('contacts.csv'),
  defaultChannelId: Id.nullable().default(null),
  defaultOwnerId: Id.nullable().default(null),
});
export type ImportKind = z.infer<typeof ImportKind>;
export type ImportJob = z.infer<typeof ImportJob>;
