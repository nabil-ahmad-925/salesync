import { z } from 'zod';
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
// Input-only rules (the stored Note schema stays lenient so older records keep loading): a note is never blank, and
// it links to a bounded number of distinct records.
const NoteHtml = Html.refine((s) => s.trim().length > 0, 'Note content cannot be blank');
const MAX_LINKS = 50;
const uniqIds = z.array(Id).max(MAX_LINKS).transform((a) => [...new Set(a)]);
export const InputLinks = z.object({ contactIds: uniqIds, organizationIds: uniqIds, leadIds: uniqIds, dealIds: uniqIds });
export const CreateNoteInput = z.object({
  contentHtml: NoteHtml,
  pinned: z.boolean().default(false),
  links: InputLinks,
});
export const UpdateNoteInput = z.object({ contentHtml: NoteHtml.optional(), pinned: z.boolean().optional(), links: InputLinks.optional() });
export const CreateCommentInput = z.object({ content: NoteComment.shape.content.refine((s) => s.trim().length > 0, 'Comment cannot be blank') });
export type Note = z.infer<typeof Note>;
export type NoteComment = z.infer<typeof NoteComment>;
