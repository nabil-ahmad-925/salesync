import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as projects } from '../src/handlers/projects';
import { newId } from '../src/shared/db/util';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());

let admin: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); });
afterAll(dropTables);

const post = (path: string, body: unknown) => call(projects, admin, 'POST', path, body);
const column = async () => (await post('/project-columns', { name: `Col-${newId()}` })).body.id as string;
const project = async (columnId: string, extra: Record<string, unknown> = {}) => (await post('/projects', { title: 'P', columnId, ...extra })).body;

describe('completing a project', () => {
  const complete = (id: string) => call(projects, admin, 'PATCH', `/projects/${id}`, { completedOn: '2027-01-02' });

  it('is refused while a task is pending and allowed once every task is done', async () => {
    const p = await project(await column());
    const task = (await post('/project-tasks', { projectId: p.id, subject: 'T' })).body;
    const sub = (await post('/project-tasks', { projectId: p.id, subject: 'Sub', parentId: task.id })).body;
    const refused = await complete(p.id);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain('2 pending tasks');
    expect((await post(`/project-tasks/${task.id}/done`, {})).status).toBe(200);
    expect((await complete(p.id)).body.message).toContain('1 pending task.');
    expect((await call(projects, admin, 'DELETE', `/project-tasks/${sub.id}`)).status).toBe(200);
    const done = await complete(p.id);
    expect(done.status).toBe(200);
    expect(done.body.completedOn).toBe('2027-01-02');
  });

  it('allows a project without tasks, and leaves other edits alone while tasks are pending', async () => {
    const col = await column();
    expect((await complete((await project(col)).id)).status).toBe(200);
    const p = await project(col);
    await post('/project-tasks', { projectId: p.id, subject: 'T' });
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: 'Renamed' })).status).toBe(200);
  });
});

describe('tasks of a completed project', () => {
  const read = async (id: string) => (await call(projects, admin, 'GET', `/projects/${id}`)).body;
  const completed = async () => {
    const p = await project(await column()); const task = (await post('/project-tasks', { projectId: p.id, subject: 'First', done: true })).body;
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { completedOn: '2027-01-02' })).status).toBe(200);
    return { id: p.id as string, task };
  };

  it('refuses a new task until the project is reopened with it', async () => {
    const { id } = await completed();
    const refused = await post('/project-tasks', { projectId: id, subject: 'Late' });
    expect([refused.status, refused.body.error]).toEqual([409, 'project_completed']);
    const before = await read(id);
    expect(before).toMatchObject({ completedOn: '2027-01-02', taskCount: 1 });

    const made = await post('/project-tasks', { projectId: id, subject: 'Late', reopenProject: true });
    expect(made.status).toBe(201);
    expect(made.body).not.toHaveProperty('reopenProject');
    expect(await read(id)).toMatchObject({ completedOn: null, taskCount: 2, doneTaskCount: 1, version: before.version + 1 });
  });

  it('asks the same before a finished task is opened again', async () => {
    const ways = [(id: string, x: object) => post(`/project-tasks/${id}/undone`, x), (id: string, x: object) => call(projects, admin, 'PATCH', `/project-tasks/${id}`, { done: false, ...x })];
    for (const open of ways) {
      const { id, task } = await completed();
      expect((await open(task.id, {})).body.error).toBe('project_completed');
      expect((await open(task.id, { reopenProject: true })).body.done).toBe(false);
      expect(await read(id)).toMatchObject({ completedOn: null, doneTaskCount: 0 });
    }
  });

  it('leaves other edits to a finished task alone', async () => {
    const { id, task } = await completed();
    expect((await call(projects, admin, 'PATCH', `/project-tasks/${task.id}`, { subject: 'Renamed', done: true })).status).toBe(200);
    expect((await read(id)).completedOn).toBe('2027-01-02');
  });
});

describe('projects input hardening', () => {
  it('rejects blank names, titles and comments', async () => {
    const col = await column();
    const p = await project(col);
    expect((await post('/project-columns', { name: '   ' })).status).toBe(400);
    expect((await post('/projects', { title: '   ', columnId: col })).status).toBe(400);
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { title: '   ' })).status).toBe(400);
    expect((await post(`/projects/${p.id}/comments`, { content: '   ' })).status).toBe(400);
    expect((await project(col, { title: '  Padded  ' })).title).toBe('Padded');
  });

  it('only accepts http(s) links', async () => {
    const col = await column();
    const bad = 'javascript:alert(1)';
    for (const extra of [{ liveUrl: bad }, { repoUrl: bad }, { links: [{ label: 'x', url: bad }] }, { looms: [{ title: 'x', url: bad }] }]) {
      expect((await post('/projects', { title: 'P', columnId: col, ...extra })).status).toBe(400);
    }
    expect((await post('/projects', { title: 'P', columnId: col, liveUrl: 'https://example.com', repoUrl: null })).status).toBe(201);
  });

  it('answers oversized ids with 4xx, not 500', async () => {
    const huge = 'x'.repeat(3000);
    for (const path of [`/projects/${huge}`, `/project-columns/${huge}/projects`, `/project-tasks/${huge}`]) {
      expect((await call(projects, admin, 'GET', path)).status).toBe(404);
    }
    expect((await call(projects, admin, 'GET', '/projects', undefined, { columnId: huge })).status).toBe(200);
  });

  it('rejects oversized values instead of failing at the database or KMS', async () => {
    const col = await column();
    expect((await post('/projects', { title: 'P', columnId: col, techStack: Array(5000).fill('t'.repeat(100)) })).status).toBe(400);
    expect((await post('/project-columns', { name: 'Big colour', color: 'c'.repeat(500_000) })).status).toBe(400);
    expect((await post('/projects', { title: 'P', columnId: col, credentials: [{ label: 'x', secret: 's'.repeat(5000) }] })).status).toBe(400);
  });

  it('rejects members that are not users, without blocking edits to existing projects', async () => {
    const col = await column();
    expect((await post('/projects', { title: 'P', columnId: col, memberIds: [newId()] })).status).toBe(404);
    const p = await project(col, { memberIds: [admin.user.id] });
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { memberIds: [admin.user.id, newId()] })).status).toBe(404);
    expect((await call(projects, admin, 'PATCH', `/projects/${p.id}`, { memberIds: [admin.user.id] })).status).toBe(200);
  });
});
