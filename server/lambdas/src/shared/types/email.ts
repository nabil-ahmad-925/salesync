import { z } from 'zod';
import { Id, IsoTimestamp, Html, RecordLinks, Audit } from './primitives';
import { InputLinks } from './note';

const Addr = z.object({ name: z.string().optional(), email: z.string() });
export const EmailThread = z.object({
  id: Id, accountId: Id, providerThreadId: z.string(), subject: z.string(), snippet: z.string(),
  participants: z.array(Addr), folder: z.enum(['inbox', 'archive']), isUnread: z.boolean(),
  messageCount: z.number().int().nonnegative(), lastMessageAt: IsoTimestamp, links: RecordLinks,
  linksTruncated: z.boolean().default(false),
  ownerId: Id,
}).merge(Audit);
export const EmailMessage = z.object({
  id: Id, threadId: Id, providerMessageId: z.string(), direction: z.enum(['inbound', 'outbound']),
  from: Addr, to: z.array(Addr), cc: z.array(Addr), bcc: z.array(Addr), subject: z.string(), snippet: z.string(),
  sentAt: IsoTimestamp, bodyS3Key: z.string(), attachmentFileIds: z.array(Id),
});
export const EmailDraft = z.object({
  id: Id, accountId: Id, authorId: Id, to: z.array(z.string().email()), cc: z.array(z.string().email()),
  bcc: z.array(z.string().email()), subject: z.string().max(998), bodyHtml: Html,
  status: z.enum(['draft', 'queued', 'sending', 'failed']), error: z.string().nullable(),
  sendLeaseAt: IsoTimestamp.nullable().default(null),
  sendStartedAt: IsoTimestamp.nullable().default(null),
  scheduledAt: IsoTimestamp.nullable(), templateId: Id.nullable(), links: RecordLinks,
}).merge(Audit);
export const EmailTemplate = z.object({
  id: Id, name: z.string().min(1), subject: z.string(), bodyHtml: Html, ownerId: Id, isShared: z.boolean(),
}).merge(Audit);

// Input-only rules. Stored drafts keep the lenient shapes above.
// Up to 100 addresses per field (so a draft always fits in one database item); the same address written twice, in any letter case, is kept once.
const MAX_RECIPIENTS = 100;
const Recipients = z.array(z.string().email()).max(MAX_RECIPIENTS).transform((list) => {
  const seen = new Set<string>();
  return list.filter((a) => { const k = a.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
});
const TemplateName = z.string().max(200).refine((s) => s.trim().length > 0, 'Name cannot be blank');
const TemplateSubject = z.string().max(998);

export const CreateDraftInput = z.object({
  accountId: Id,
  to: Recipients.default([]), cc: Recipients.default([]),
  bcc: Recipients.default([]), subject: z.string().max(998).default(''), bodyHtml: Html.default(''),
  scheduledAt: IsoTimestamp.nullable().default(null), templateId: Id.nullable().default(null),
  links: InputLinks.optional(),
});
export const UpdateDraftInput = z.object({
  to: Recipients.optional(), cc: Recipients.optional(),
  bcc: Recipients.optional(), subject: z.string().max(998).optional(), bodyHtml: Html.optional(),
  scheduledAt: IsoTimestamp.nullable().optional(), templateId: Id.nullable().optional(),
  links: InputLinks.optional(),
});
export const LinkThreadInput = z.object({ links: InputLinks });
export const CreateTemplateInput = z.object({ name: TemplateName, subject: TemplateSubject.default(''), bodyHtml: Html, isShared: z.boolean().default(false) });
// Written out (not CreateTemplateInput.partial()) so an omitted field is left alone instead of being reset to its default.
export const UpdateTemplateInput = z.object({ name: TemplateName.optional(), subject: TemplateSubject.optional(), bodyHtml: Html.optional(), isShared: z.boolean().optional() });
export type EmailThread = z.infer<typeof EmailThread>;
export type EmailMessage = z.infer<typeof EmailMessage>;
export type EmailDraft = z.infer<typeof EmailDraft>;
export type EmailTemplate = z.infer<typeof EmailTemplate>;
