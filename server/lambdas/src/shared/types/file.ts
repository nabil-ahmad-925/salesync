import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, RecordLinks, Audit } from './primitives';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const ALLOWED_MIME = [
  'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv', 'text/markdown',
  'application/zip', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
] as const;

export const FileRecord = z.object({
  id: Id,
  name: z.string().min(1).max(255),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative().max(MAX_UPLOAD_BYTES),
  s3Key: z.string(),
  links: RecordLinks,
  canvasId: Id.nullable(),
  projectId: Id.nullable(),
  uploadedBy: Id,
}).merge(Audit);
export const UploadUrlInput = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.enum(ALLOWED_MIME),
  sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
});
export const RegisterFileInput = z.object({
  s3Key: z.string().min(1),
  name: z.string().min(1).max(255),
  mimeType: z.enum(ALLOWED_MIME),
  sizeBytes: z.number().int().nonnegative().max(MAX_UPLOAD_BYTES),
  links: RecordLinks.optional(),
  canvasId: Id.nullable().optional(),
  projectId: Id.nullable().optional(),
});
export type FileRecord = z.infer<typeof FileRecord>;
export type StoredFileRecord = FileRecord & DynamoPrimaryKey;
