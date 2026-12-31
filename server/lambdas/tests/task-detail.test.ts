import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as projects } from '../src/handlers/projects';
import { newId } from '../src/shared/db/util';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());

let admin: TestUser; let rep: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); rep = await makeUser('rep'); });
afterAll(dropTables);

const post = (path: string, body: unknown, as = admin) => call(projects, as, 'POST', path, body);
const get = (path: string, query?: Record<string, string>) => call(projects, admin, 'GET', path, undefined, query);
const patch = (path: string, body: unknown, as = admin) => call(projects, as, 'PATCH', path, body);
const del = (path: string, as = admin) => call(projects, as, 'DELETE', path);
const project = async () => {
  const columnId = (await post('/project-columns', { name: `Col-${newId()}` })).body.id as string;
  return (await post('/projects', { title: 'P', columnId })).body;
};
const task = async (projectId: string, extra: Record<string, unknown> = {}) => (await post('/project-tasks', { projectId, subject: 'T', ...extra })).body;

describe('task details', () => {
  it('stores a description and the milestone flag, with empty defaults', async () => {
    const t = await task((await project()).id);
    expect(t).toMatchObject({ description: '', milestone: false, parentId: null, dependsOn: [] });
    const next = (await patch(`/project-tasks/${t.id}`, { description: 'Why', milestone: true, version: t.version })).body;
    expect(next).toMatchObject({ description: 'Why', milestone: true });
  });

  it('keeps subtasks one level deep, inside one project, and deletes them with their parent', async () => {
    const p = await project(); const parent = await task(p.id); const child = await task(p.id, { parentId: parent.id });
    expect(child.parentId).toBe(parent.id);
    expect((await post('/project-tasks', { projectId: p.id, subject: 'deeper', parentId: child.id })).status).toBe(400);
    expect((await post('/project-tasks', { projectId: (await project()).id, subject: 'elsewhere', parentId: parent.id })).status).toBe(404);
    expect((await del(`/project-tasks/${parent.id}`)).status).toBe(200);
    expect((await get(`/project-tasks/${child.id}`)).status).toBe(404);
    expect((await get(`/projects/${p.id}`)).body.progress.total).toBe(0);
  });

  it('refuses dependencies on itself, on other projects, or in a loop', async () => {
    const p = await project(); const a = await task(p.id); const b = await task(p.id, { dependsOn: [a.id] });
    expect(b.dependsOn).toEqual([a.id]);
    expect((await patch(`/project-tasks/${a.id}`, { dependsOn: [a.id] })).status).toBe(400);
    expect((await patch(`/project-tasks/${a.id}`, { dependsOn: [b.id] })).status).toBe(400);
    const other = await task((await project()).id);
    expect((await patch(`/project-tasks/${a.id}`, { dependsOn: [other.id] })).status).toBe(404);
    await del(`/project-tasks/${a.id}`);
    expect((await patch(`/project-tasks/${b.id}`, { subject: 'still editable', dependsOn: [a.id] })).status).toBe(200);
  });

  it('keeps notes and their count', async () => {
    const t = await task((await project()).id); const base = `/project-tasks/${t.id}/notes`;
    expect((await post(base, { content: '   ' })).status).toBe(400);
    const note = (await post(base, { content: 'first' })).body;
    await post(base, { content: 'second' });
    expect((await get(base)).body.items.map((n: { content: string }) => n.content)).toEqual(['second', 'first']);
    expect((await get(`/project-tasks/${t.id}`)).body.notesCount).toBe(2);
    expect((await patch(`${base}/${note.id}`, { content: 'edited' })).body.content).toBe('edited');
    // Sales reps can read project records but not change them.
    expect((await post(base, { content: 'no' }, rep)).status).toBe(403);
    expect((await patch(`${base}/${note.id}`, { content: 'no' }, rep)).status).toBe(403);
    expect((await del(`${base}/${note.id}`)).status).toBe(200);
    expect((await del(`${base}/${note.id}`)).status).toBe(404);
    // Editing the task afterwards does not reset the count.
    await patch(`/project-tasks/${t.id}`, { subject: 'renamed' });
    expect((await get(`/project-tasks/${t.id}`)).body.notesCount).toBe(1);
  });

  it('saves named task groups on the project and lets a task join one', async () => {
    const p = await project();
    const next = (await patch(`/projects/${p.id}`, { taskGroups: [{ name: 'Design' }], version: p.version })).body;
    expect(next.taskGroups[0]).toMatchObject({ name: 'Design' });
    expect((await task(p.id, { groupId: next.taskGroups[0].id })).groupId).toBe(next.taskGroups[0].id);
  });
});
