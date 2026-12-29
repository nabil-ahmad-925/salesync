import { z } from 'zod';
import { Id, IsoTimestamp, Html, RecordLinks, Audit } from './primitives';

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

export const CreateDraftInput = z.object({
  accountId: Id,
  to: z.array(z.string().email()).default([]), cc: z.array(z.string().email()).default([]),
  bcc: z.array(z.string().email()).default([]), subject: z.string().max(998).default(''), bodyHtml: Html.default(''),
  scheduledAt: IsoTimestamp.nullable().default(null), templateId: Id.nullable().default(null),
  links: RecordLinks.optional(),
});
export const UpdateDraftInput = z.object({
  to: z.array(z.string().email()).optional(), cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(), subject: z.string().max(998).optional(), bodyHtml: Html.optional(),
  scheduledAt: IsoTimestamp.nullable().optional(), templateId: Id.nullable().optional(),
  links: RecordLinks.optional(),
});
export const LinkThreadInput = z.object({ links: RecordLinks });
export const CreateTemplateInput = z.object({ name: z.string().min(1), subject: z.string().default(''), bodyHtml: Html, isShared: z.boolean().default(false) });
export type EmailThread = z.infer<typeof EmailThread>;
export type EmailMessage = z.infer<typeof EmailMessage>;
export type EmailDraft = z.infer<typeof EmailDraft>;
export type EmailTemplate = z.infer<typeof EmailTemplate>;
