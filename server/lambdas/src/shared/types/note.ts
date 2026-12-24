import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp, Html, RecordLinks, Audit } from './primitives';

export const Note = z.object({
  id: Id,
  contentHtml: Html,
  contentText: Html,
  pinned: z.boolean(),
  links: RecordLinks,
  authorId: Id,
  createdVia: z.enum(['ui', 'api']),
}).merge(Audit);
export const NoteComment = z.object({
  id: Id, noteId: Id, authorId: Id, content: z.string().min(1).max(5000), createdAt: IsoTimestamp,
});
export const CreateNoteInput = z.object({
  contentHtml: Html.min(1),
  pinned: z.boolean().default(false),
  links: RecordLinks,
});
export const UpdateNoteInput = z.object({ contentHtml: Html.min(1).optional(), pinned: z.boolean().optional(), links: RecordLinks.optional() });
export const CreateCommentInput = z.object({ content: NoteComment.shape.content });
export type Note = z.infer<typeof Note>;
export type NoteComment = z.infer<typeof NoteComment>;
export type StoredNote = Note & DynamoPrimaryKey;
export type StoredNoteComment = NoteComment & DynamoPrimaryKey;
