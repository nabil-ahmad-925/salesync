import { z } from 'zod';
import { Id, RecordLinks, Audit } from './primitives';
import { InputLinks } from './note';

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
// File names are shown to people and put in a download header: no blank names, no control characters (CR/LF would split a header).
const FileName = z.string().max(255).refine((n) => n.trim().length > 0, 'File name cannot be blank').refine((n) => !/[\u0000-\u001f\u007f]/.test(n), 'File name cannot contain control characters');
export const UploadUrlInput = z.object({
  name: FileName,
  mimeType: z.enum(ALLOWED_MIME),
  sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
});
export const RegisterFileInput = z.object({
  s3Key: z.string().min(1).max(600),
  name: FileName,
  mimeType: z.enum(ALLOWED_MIME),
  sizeBytes: z.number().int().nonnegative().max(MAX_UPLOAD_BYTES),
  links: InputLinks.optional(),
  canvasId: Id.nullable().optional(),
  projectId: Id.nullable().optional(),
});
export type FileRecord = z.infer<typeof FileRecord>;
