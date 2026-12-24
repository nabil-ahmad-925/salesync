import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoDate, count } from './primitives';

export const ProjectTask = z.object({
  id: Id,
  projectId: Id,
  phaseId: Id.nullable(),
  groupId: Id.nullable(),
  subject: z.string().min(1).max(300),
  done: z.boolean(),
  startDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  assigneeIds: z.array(Id),
  priority: z.enum(['low', 'medium', 'high']).nullable(),
  notesCount: count,
});

export const CreateProjectTaskInput = ProjectTask.omit({ id: true, done: true, notesCount: true }).extend({
  done: z.boolean().optional(),
});

export const UpdateProjectTaskInput = CreateProjectTaskInput.partial();

export type ProjectTask = z.infer<typeof ProjectTask>;
export type StoredProjectTask = ProjectTask & DynamoPrimaryKey;
export type CreateProjectTaskInput = z.infer<typeof CreateProjectTaskInput>;
export type UpdateProjectTaskInput = z.infer<typeof UpdateProjectTaskInput>;
