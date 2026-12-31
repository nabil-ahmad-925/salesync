import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as canvas } from '../src/handlers/canvas';
import { newId } from '../src/shared/db/util';

let admin: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); });
afterAll(dropTables);

const req = (method: string, path: string, body?: unknown, query?: Record<string, string>) => call(canvas, admin, method, path, body, query);
const newCanvas = async () => (await req('POST', '/canvases', { title: 'C' })).body.id as string;
const node = (extra: Record<string, unknown> = {}) => ({ id: newId(), type: 'text', markdown: 'hi', x: 0, y: 0, ...extra });
const save = (id: string, n: unknown) => req('POST', `/canvases/${id}/changes`, { upsertNodes: [n] });

describe('canvas input hardening', () => {
  it('rejects blank folder names and titles, and trims them', async () => {
    expect((await req('POST', '/canvas-folders', { name: '   ' })).status).toBe(400);
    expect((await req('POST', '/canvases', { title: '   ' })).status).toBe(400);
    expect((await req('PATCH', `/canvases/${await newCanvas()}`, { title: '   ' })).status).toBe(400);
    expect((await req('POST', '/canvases', { title: '  Padded  ' })).body.title).toBe('Padded');
  });

  it('bounds tags', async () => {
    expect((await req('POST', '/canvases', { title: 'C', tags: Array(5000).fill('t'.repeat(100)) })).status).toBe(400);
    expect((await req('POST', '/canvases', { title: 'C', tags: ['  '] })).status).toBe(400);
  });

  it('rejects script links on link nodes', async () => {
    const id = await newCanvas();
    expect((await save(id, node({ type: 'link', url: 'javascript:alert(1)' }))).status).toBe(400);
    expect((await save(id, node({ type: 'link', url: 'https://example.com' }))).status).toBe(200);
  });

  it('rejects absurd numbers and colours instead of failing at the database', async () => {
    const id = await newCanvas();
    expect((await save(id, node({ x: 1e200 }))).status).toBe(400);
    expect((await save(id, node({ width: 1e200 }))).status).toBe(400);
    expect((await save(id, node({ color: 'c'.repeat(500_000) }))).status).toBe(400);
    expect((await req('PATCH', `/canvases/${id}`, { viewport: { x: 1e200, y: 0, zoom: 1 } })).status).toBe(400);
    expect((await req('PATCH', `/canvases/${id}`, { viewport: { x: 0, y: 0, zoom: -1 } })).status).toBe(400);
    expect((await save(id, node({ x: -5000.5, y: 12, color: '#64748b' }))).status).toBe(200);
  });

  it('answers oversized ids with 4xx, not 500', async () => {
    const huge = 'x'.repeat(3000);
    expect((await req('GET', `/canvases/${huge}`)).status).toBe(404);
    expect((await req('DELETE', `/canvases/${huge}`)).status).toBe(404);
    expect((await req('PATCH', `/canvas-folders/${huge}`, { name: 'x' })).status).toBe(404);
    expect((await req('GET', '/canvases', undefined, { folderId: huge })).status).toBe(200);
  });
});
