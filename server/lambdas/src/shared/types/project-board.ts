import { z } from 'zod';
import { Id, IsoTimestamp, IsoDate, Html, Audit, count } from './primitives';

/** A real calendar date (YYYY-MM-DD); the shared IsoDate only checks the shape. */
export const CalendarDate = IsoDate.refine((v) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; }, 'Not a real calendar date');
/** Projects "labels" are the established `tags` field: short free-text chips. */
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
  /** Which collection drives `progress`: project tasks (default) or the inline checklist. */
  progressSource: z.enum(PROGRESS_SOURCES).default('tasks'),
  /** Server-owned counters, kept in the same transaction as every task write. */
  taskCount: count.default(0), doneTaskCount: count.default(0),
  archivedAt: IsoTimestamp.nullable().default(null),
  /** Set (server-owned) when deletion begins; from then on no task or project mutation may commit. */
  deleteStartedAt: IsoTimestamp.nullable().default(null),
  looms: z.array(z.object({ id: Id, title: z.string(), url: z.string().url() })),
  links: z.array(z.object({ id: Id, label: z.string(), url: z.string().url() })),
  credentials: z.array(CredentialEntry),
  checklist: z.array(z.object({ id: Id, text: z.string(), done: z.boolean() })),
  attachmentFileIds: z.array(Id), coverFileId: Id.nullable(), memberIds: z.array(Id),
  isArchived: z.boolean(), version: z.number().int().nonnegative(),
}).merge(Audit);
export const ProjectComment = z.object({ id: Id, projectId: Id, authorId: Id, content: z.string().min(1).max(5000), createdAt: IsoTimestamp });

export const CreateColumnInput = z.object({ name: BoardColumn.shape.name, color: z.string().default('#64748b'), beforeId: Id.nullable().optional() });
export const UpdateColumnInput = z.object({ name: BoardColumn.shape.name.optional(), color: z.string().optional() });
const CredentialInput = z.object({ id: Id.optional(), label: z.string().min(1), username: z.string().nullable().default(null), notes: z.string().nullable().default(null), secret: z.string().optional() });
const projectEditable = PortfolioProject.omit({
  id: true, columnId: true, rank: true, credentials: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true, version: true, isArchived: true,
  taskCount: true, doneTaskCount: true, archivedAt: true, deleteStartedAt: true,
}).extend({
  // Re-declared without defaults so `.partial()` in UpdateProjectInput never overwrites fields a PATCH did not send.
  startDate: CalendarDate.nullable(), endDate: CalendarDate.nullable(), linkedDealIds: z.array(Id).max(50), progressSource: z.enum(PROGRESS_SOURCES),
  looms: z.array(z.object({ id: Id.optional(), title: z.string(), url: z.string().url() })), links: z.array(z.object({ id: Id.optional(), label: z.string(), url: z.string().url() })), checklist: z.array(z.object({ id: Id.optional(), text: z.string(), done: z.boolean() })) });
export const CreateProjectInput = projectEditable.partial().extend({ title: z.string().min(1).max(200), columnId: Id, credentials: z.array(CredentialInput).optional() });
export const UpdateProjectInput = projectEditable.partial().extend({ credentials: z.array(CredentialInput).optional(), version: z.number().int().optional() });
export const MoveProjectInput = z.object({ columnId: Id, beforeId: Id.nullable().optional(), version: z.number().int().optional() });
export const ArchiveProjectInput = z.object({ version: z.number().int().optional() });
export const UnarchiveProjectInput = z.object({ columnId: Id.optional(), version: z.number().int().optional() });
export const CreateProjectCommentInput = z.object({ content: z.string().min(1).max(5000) });
export type BoardColumn = z.infer<typeof BoardColumn>;
export type PortfolioProject = z.infer<typeof PortfolioProject>;
export type CredentialEntry = z.infer<typeof CredentialEntry>;
export type ProjectComment = z.infer<typeof ProjectComment>;
