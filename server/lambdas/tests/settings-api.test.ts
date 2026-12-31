import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as settings } from '../src/handlers/settings';
import { handler as leads } from '../src/handlers/leads';

let admin: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); });
afterAll(dropTables);
const req = (method: string, path: string, body?: unknown, query?: Record<string, string>) => call(settings, admin, method, path, body, query);
const condition = { field: 'title', operator: 'eq', value: 'x' };

describe('channel keys', () => {
  it('stay unique when a channel is edited', async () => {
    const a = (await req('POST', '/channels', { key: 'aaa', name: 'A' })).body;
    const b = (await req('POST', '/channels', { key: 'bbb', name: 'B' })).body;
    expect((await req('PATCH', `/channels/${b.id}`, { key: 'aaa' })).status).toBe(409);
    expect((await req('PATCH', `/channels/${a.id}`, { key: 'aaa', name: 'A2' })).status).toBe(200);
  });
});

describe('settings input', () => {
  it('rejects blank names', async () => {
    for (const [path, body] of [['/labels', { name: '   ' }], ['/channels', { key: 'ccc', name: '   ' }], ['/field-options', { fieldKey: 'contact.status', label: '   ' }], ['/saved-filters', { name: '   ', entityType: 'lead', conditions: [] }]] as const) {
      expect((await req('POST', path, body)).status, path).toBe(400);
    }
  });
  it('rejects oversized values with 400, never 500', async () => {
    const big = 'x'.repeat(500_000);
    const results = [
      await req('POST', '/labels', { name: 'L', color: big }),
      await req('POST', '/saved-filters', { name: 'F', entityType: 'lead', conditions: [{ ...condition, value: big }] }),
      await req('POST', '/saved-filters', { name: 'F', entityType: 'lead', conditions: [{ ...condition, field: big }] }),
      await req('PUT', '/view-preferences/leads', { dealCardFields: [big] }),
      await req('PUT', '/view-preferences/leads', { columns: [{ key: big, visible: true }] }),
      await req('PUT', '/view-preferences/leads', { sortBy: big }),
    ];
    expect(results.map((r) => r.status)).toEqual(results.map(() => 400));
  });
  it('answers huge ids and keys with 4xx, never 500', async () => {
    const huge = 'z'.repeat(3000);
    for (const path of ['labels', 'channels', 'field-options', 'saved-filters']) {
      expect((await req('PATCH', `/${path}/${huge}`, {})).status, path).toBe(404);
      expect((await req('DELETE', `/${path}/${huge}`)).status, path).toBe(404);
    }
    expect((await req('GET', `/view-preferences/${huge}`)).status).toBe(400);
  });
  it('answers a huge savedFilterId on a list with 404, never 500', async () => {
    expect((await call(leads, admin, 'GET', '/leads', undefined, { savedFilterId: 'z'.repeat(3000) })).status).toBe(404);
  });
  it('still accepts normal values', async () => {
    expect((await req('POST', '/saved-filters', { name: 'ok', entityType: 'lead', conditions: [condition, { field: 'title', operator: 'in', value: ['a', 'b'] }, { field: 'contactId', operator: 'is_empty' }] })).status).toBe(201);
    expect((await req('PUT', '/view-preferences/leads', { sortBy: 'title', sortDirection: 'asc', columns: [{ key: 'title', visible: true, width: 120 }] })).status).toBe(200);
    expect((await req('GET', '/view-preferences/leads')).status).toBe(200);
  });
});
