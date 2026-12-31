import { z } from 'zod';
import { Id, IsoTimestamp, IsoDate, InputIsoDate, Html, Audit, count, isSafeLink } from './primitives';


export const CalendarDate = IsoDate.refine((v) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; }, 'Not a real calendar date');

export const ProjectTag = z.string().trim().min(1).max(40);
export const PROGRESS_SOURCES = ['tasks', 'checklist'] as const;

export const BoardColumn = z.object({ id: Id, name: z.string().min(1).max(80), color: z.string(), rank: z.string() }).merge(Audit);
export const CredentialEntry = z.object({
  id: Id, label: z.string().min(1), username: z.string().nullable(), notes: z.string().nullable(), secretCipher: z.string(),
});
export const PublicCredentialEntry = CredentialEntry.omit({ secretCipher: true });
export const PortfolioProject = z.object({
  id: Id, columnId: Id, rank: z.string(), title: z.string().min(1).max(200), summary: z.string().max(1000),
  descriptionHtml: Html, clientName: z.string().nullable(), liveUrl: z.string().nullable(), repoUrl: z.string().nullable(),
  completedOn: IsoDate.nullable(), techStack: z.array(z.string()), tags: z.array(ProjectTag).max(20),
  startDate: CalendarDate.nullable().default(null), endDate: CalendarDate.nullable().default(null),
  linkedDealIds: z.array(Id).max(50).default([]),

  progressSource: z.enum(PROGRESS_SOURCES).default('tasks'),

  // Named groups that this project's tasks can be sorted into.
  taskGroups: z.array(z.object({ id: Id, name: z.string() })).default([]),

  taskCount: count.default(0), doneTaskCount: count.default(0),
  archivedAt: IsoTimestamp.nullable().default(null),

  deleteStartedAt: IsoTimestamp.nullable().default(null),
  looms: z.array(z.object({ id: Id, title: z.string(), url: z.string().url() })),
  links: z.array(z.object({ id: Id, label: z.string(), url: z.string().url() })),
  credentials: z.array(CredentialEntry),
  checklist: z.array(z.object({ id: Id, text: z.string(), done: z.boolean() })),
  attachmentFileIds: z.array(Id), coverFileId: Id.nullable(), memberIds: z.array(Id),
  isArchived: z.boolean(), version: z.number().int().nonnegative(),
}).merge(Audit);
export const ProjectComment = z.object({ id: Id, projectId: Id, authorId: Id, content: z.string().min(1).max(5000), createdAt: IsoTimestamp });

// Rules for what a client SENDS. The stored schemas above stay lenient so that older records still read back.
const ColumnName = z.string().trim().min(1).max(80);
const Color = z.string().max(32);
const Title = z.string().trim().min(1).max(200);
const Link = z.string().max(2000).refine(isSafeLink, 'Links must be web addresses');
const AbsoluteLink = z.string().url().max(2000).refine(isSafeLink, 'Links must be web addresses');
// KMS encrypts at most 4096 bytes directly.
const Secret = z.string().refine((s) => Buffer.byteLength(s, 'utf8') <= 4096, 'Secret is too long (max 4096 bytes)');
export const CreateColumnInput = z.object({ name: ColumnName, color: Color.default('#64748b'), beforeId: Id.nullable().optional() });
export const UpdateColumnInput = z.object({ name: ColumnName.optional(), color: Color.optional() });
const CredentialInput = z.object({ id: Id.optional(), label: z.string().trim().min(1).max(200), username: z.string().max(200).nullable().default(null), notes: z.string().max(2000).nullable().default(null), secret: Secret.optional() });
const projectEditable = PortfolioProject.omit({
  id: true, columnId: true, rank: true, credentials: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, version: true, isArchived: true,
  taskCount: true, doneTaskCount: true, archivedAt: true, deleteStartedAt: true,
}).extend({

  completedOn: InputIsoDate.nullable(), startDate: CalendarDate.nullable(), endDate: CalendarDate.nullable(), linkedDealIds: z.array(Id).max(50), progressSource: z.enum(PROGRESS_SOURCES),
  // List sizes are bounded so one project cannot exceed DynamoDB's 400 KB item limit.
  title: Title, clientName: z.string().max(200).nullable(), liveUrl: Link.nullable(), repoUrl: Link.nullable(),
  techStack: z.array(z.string().max(80)).max(50), attachmentFileIds: z.array(Id).max(100), memberIds: z.array(Id).max(50),
  looms: z.array(z.object({ id: Id.optional(), title: z.string().max(200), url: AbsoluteLink })).max(50), links: z.array(z.object({ id: Id.optional(), label: z.string().max(200), url: AbsoluteLink })).max(50), checklist: z.array(z.object({ id: Id.optional(), text: z.string().max(500), done: z.boolean() })).max(200),
  taskGroups: z.array(z.object({ id: Id.optional(), name: z.string().trim().min(1).max(80) })).max(50) });
export const CreateProjectInput = projectEditable.partial().extend({ title: Title, columnId: Id, credentials: z.array(CredentialInput).max(20).optional() });
export const UpdateProjectInput = projectEditable.partial().extend({ credentials: z.array(CredentialInput).max(20).optional(), version: z.number().int().optional() });
export const MoveProjectInput = z.object({ columnId: Id, beforeId: Id.nullable().optional(), version: z.number().int().optional() });
export const ArchiveProjectInput = z.object({ version: z.number().int().optional() });
export const UnarchiveProjectInput = z.object({ columnId: Id.optional(), version: z.number().int().optional() });
export const CreateProjectCommentInput = z.object({ content: z.string().max(5000).refine((s) => s.trim().length > 0, 'Comment cannot be empty') });
export type BoardColumn = z.infer<typeof BoardColumn>;
export type PortfolioProject = z.infer<typeof PortfolioProject>;
export type CredentialEntry = z.infer<typeof CredentialEntry>;
export type ProjectComment = z.infer<typeof ProjectComment>;
