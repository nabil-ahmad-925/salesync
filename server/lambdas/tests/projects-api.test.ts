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
