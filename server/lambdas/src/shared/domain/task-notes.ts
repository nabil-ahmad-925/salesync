// Notes written on a project task. They live beside the task, and the task keeps a count of them.
import { tables } from '../db/client';
import { pagedQuery } from '../db/repository';
import { transact, type TxItem } from '../db/tx';
import { newId, nowIso } from '../db/util';
import { forbidden, notFound } from '../http/errors';
import { TaskNote, type ProjectTask } from '../types/project-task';

const key = (taskId: string, noteId: string) => ({ PK: `PTASK#${taskId}`, SK: `NOTE#${noteId}` });
const item = (n: TaskNote) => ({ ...n, ...key(n.taskId, n.id), _entityType: 'ProjectTaskNote', schemaVersion: 1 });
const count = (taskId: string, by: number): TxItem => ({
  Update: {
    TableName: tables.projectTasks, Key: { PK: `PTASK#${taskId}`, SK: 'META' }, UpdateExpression: 'ADD #n :by',
    ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeNames: { '#n': 'notesCount' }, ExpressionAttributeValues: { ':by': by },
  },
});

export async function listTaskNotes(task: ProjectTask, limit: number, cursor: string | undefined) {
  const page = await pagedQuery({ pk: `PTASK#${task.id}`, skBegins: 'NOTE#', limit, cursor, forward: false }, (r) => TaskNote.parse(r), tables.projectTasks);
  return { items: page.items, nextCursor: page.nextCursor ?? null };
}

export async function addTaskNote(task: ProjectTask, content: string, authorId: string): Promise<TaskNote> {
  const now = nowIso();
  const note = TaskNote.parse({ id: newId(), taskId: task.id, authorId, content, createdAt: now, updatedAt: now });
  await transact([{ Put: { TableName: tables.projectTasks, Item: item(note), ConditionExpression: 'attribute_not_exists(pk)' } }, count(task.id, 1)]);
  return note;
}

interface Actor { userId: string; moderator: boolean }
async function own(task: ProjectTask, noteId: string, actor: Actor): Promise<TaskNote> {
  if (noteId.length > 64) throw notFound('note');
  const { items } = await pagedQuery({ pk: `PTASK#${task.id}`, skBegins: `NOTE#${noteId}`, limit: 1 }, (r) => TaskNote.parse(r), tables.projectTasks);
  const note = items[0];
  if (!note || note.id !== noteId) throw notFound('note');
  if (note.authorId !== actor.userId && !actor.moderator) throw forbidden('Only the author can change this note');
  return note;
}

export async function editTaskNote(task: ProjectTask, noteId: string, content: string, actor: Actor): Promise<TaskNote> {
  const note = { ...(await own(task, noteId, actor)), content, updatedAt: nowIso() };
  await transact([{ Put: { TableName: tables.projectTasks, Item: item(note), ConditionExpression: 'attribute_exists(pk)' } }]);
  return note;
}

export async function removeTaskNote(task: ProjectTask, noteId: string, actor: Actor): Promise<void> {
  const note = await own(task, noteId, actor);
  await transact([{ Delete: { TableName: tables.projectTasks, Key: key(task.id, note.id), ConditionExpression: 'attribute_exists(pk)' } }, count(task.id, -1)]);
}
