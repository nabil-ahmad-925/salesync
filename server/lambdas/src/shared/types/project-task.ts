import { z } from 'zod';
import { Id, IsoTimestamp, Audit, count } from './primitives';
import { CalendarDate } from './project-board';

export const TASK_PRIORITIES = ['low', 'medium', 'high'] as const;
export const MAX_TASK_ASSIGNEES = 10;

export const ProjectTask = z.object({
  id: Id,
  projectId: Id,
  /** A phase is a project board column (see PortfolioProject.columnId). */
  phaseId: Id.nullable(),
  /** Opaque task-group id; there is no group entity, so it is not validated against anything. */
  groupId: Id.nullable(),
  subject: z.string().trim().min(1).max(300),
  done: z.boolean(),
  doneAt: IsoTimestamp.nullable().default(null),
  startDate: CalendarDate.nullable(),
  dueDate: CalendarDate.nullable(),
  assigneeIds: z.array(Id).max(MAX_TASK_ASSIGNEES),
  priority: z.enum(TASK_PRIORITIES).nullable(),
  notesCount: count,
  version: z.number().int().nonnegative().default(0),
}).merge(Audit);

// No defaults here: `.partial()` must leave absent keys absent so a PATCH never overwrites fields it did not send.
const editable = z.object({
  projectId: Id,
  phaseId: Id.nullable(),
  groupId: Id.nullable(),
  subject: ProjectTask.shape.subject,
  startDate: CalendarDate.nullable(),
  dueDate: CalendarDate.nullable(),
  assigneeIds: z.array(Id).max(MAX_TASK_ASSIGNEES),
  priority: z.enum(TASK_PRIORITIES).nullable(),
});
const dateOrder = (v: { startDate?: string | null; dueDate?: string | null }) => !v.startDate || !v.dueDate || v.startDate <= v.dueDate;
const dateMsg = { message: 'startDate must not be after dueDate', path: ['dueDate'] };

export const CreateProjectTaskInput = editable.extend({
  phaseId: editable.shape.phaseId.default(null), groupId: editable.shape.groupId.default(null),
  startDate: editable.shape.startDate.default(null), dueDate: editable.shape.dueDate.default(null),
  assigneeIds: editable.shape.assigneeIds.default([]), priority: editable.shape.priority.default(null),
  done: z.boolean().optional(),
}).refine(dateOrder, dateMsg);
/** projectId cannot be changed; to move a task to another project, create a new one. */
export const UpdateProjectTaskInput = editable.omit({ projectId: true }).partial().extend({ done: z.boolean().optional(), version: z.number().int().optional() }).refine(dateOrder, dateMsg);
export const SetTaskDoneInput = z.object({ version: z.number().int().optional() });

export type ProjectTask = z.infer<typeof ProjectTask>;
export type CreateProjectTaskInput = z.infer<typeof CreateProjectTaskInput>;
export type UpdateProjectTaskInput = z.infer<typeof UpdateProjectTaskInput>;
