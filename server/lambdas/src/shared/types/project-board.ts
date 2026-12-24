import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp, IsoDate, Html, Audit } from './primitives';

export const BoardColumn = z.object({ id: Id, name: z.string().min(1).max(80), color: z.string(), rank: z.string() }).merge(Audit);
export const CredentialEntry = z.object({
  id: Id, label: z.string().min(1), username: z.string().nullable(), notes: z.string().nullable(), secretCipher: z.string(),
});
export const PublicCredentialEntry = CredentialEntry.omit({ secretCipher: true });
export const PortfolioProject = z.object({
  id: Id, columnId: Id, rank: z.string(), title: z.string().min(1).max(200), summary: z.string().max(1000),
  descriptionHtml: Html, clientName: z.string().nullable(), liveUrl: z.string().nullable(), repoUrl: z.string().nullable(),
  completedOn: IsoDate.nullable(), techStack: z.array(z.string()), tags: z.array(z.string()),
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
}).extend({ looms: z.array(z.object({ id: Id.optional(), title: z.string(), url: z.string().url() })), links: z.array(z.object({ id: Id.optional(), label: z.string(), url: z.string().url() })), checklist: z.array(z.object({ id: Id.optional(), text: z.string(), done: z.boolean() })) });
export const CreateProjectInput = projectEditable.partial().extend({ title: z.string().min(1).max(200), columnId: Id, credentials: z.array(CredentialInput).optional() });
export const UpdateProjectInput = projectEditable.partial().extend({ credentials: z.array(CredentialInput).optional(), isArchived: z.boolean().optional(), version: z.number().int().optional() });
export const MoveProjectInput = z.object({ columnId: Id, beforeId: Id.nullable().optional(), version: z.number().int().optional() });
export const CreateProjectCommentInput = z.object({ content: z.string().min(1).max(5000) });
export type BoardColumn = z.infer<typeof BoardColumn>;
export type PortfolioProject = z.infer<typeof PortfolioProject>;
export type CredentialEntry = z.infer<typeof CredentialEntry>;
export type ProjectComment = z.infer<typeof ProjectComment>;
export type StoredBoardColumn = BoardColumn & DynamoPrimaryKey;
export type StoredPortfolioProject = PortfolioProject & DynamoPrimaryKey;
export type StoredProjectComment = ProjectComment & DynamoPrimaryKey;
