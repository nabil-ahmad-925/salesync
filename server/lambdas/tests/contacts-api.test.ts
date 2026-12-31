import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as contacts } from '../src/handlers/contacts';
import { UpdateContactInput } from '../src/shared/types/contact';
import { UpdateDealInput } from '../src/shared/types/deal';
import { UpdateOrganizationInput } from '../src/shared/types/organization';

let admin: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); });
afterAll(dropTables);
const post = (path: string, body: unknown) => call(contacts, admin, 'POST', path, body);
const patch = (path: string, body: unknown) => call(contacts, admin, 'PATCH', path, body);

describe('a partial edit changes only what was sent', () => {
  it('keeps the contact role', async () => {
    const c = (await post('/contacts', { firstName: 'Ann', role: 'CTO' })).body;
    const res = await patch(`/contacts/${c.id}`, { lastName: 'Lee' });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('CTO');
  });
  it('does not invent values on an empty edit', () => {
    expect(UpdateContactInput.parse({})).toEqual({});
    expect(UpdateDealInput.parse({ title: 'a' })).toEqual({ title: 'a' });
    expect(UpdateOrganizationInput.parse({})).toEqual({});
  });
});

describe('contact and organization input', () => {
  it('rejects blank or oversized titles on convert-to-lead', async () => {
    const c = (await post('/contacts', { firstName: 'Bo' })).body;
    for (const title of ['   ', 'x'.repeat(201)]) expect((await post(`/contacts/${c.id}/convert-to-lead`, { title })).status).toBe(400);
  });
  it('rejects a negative value on convert-to-lead with 400, not 500', async () => {
    const c = (await post('/contacts', { firstName: 'Neg' })).body;
    expect((await post(`/contacts/${c.id}/convert-to-lead`, { value: { amount: -1, currency: 'USD' } })).status).toBe(400);
  });
  it('rejects blank names', async () => {
    expect((await post('/contacts', { firstName: '   ' })).status).toBe(400);
    expect((await post('/organizations', { name: '   ' })).status).toBe(400);
  });
  it('answers bad input with 4xx, never 500', async () => {
    const c = (await post('/contacts', { firstName: 'Cy' })).body;
    const huge = 'z'.repeat(5000);
    const cases = [
      await call(contacts, admin, 'GET', '/contacts', undefined, { organizationId: huge }),
      await call(contacts, admin, 'GET', '/contacts', undefined, { statusId: huge }),
      await call(contacts, admin, 'GET', '/contacts', undefined, { q: huge }),
      await call(contacts, admin, 'GET', '/search', undefined, { q: huge }),
      await call(contacts, admin, 'GET', '/search', undefined, { q: `${huge}@x.com` }),
      await call(contacts, admin, 'GET', `/imports/${huge}`),
      await patch(`/contacts/${c.id}`, { organizationId: 'x'.repeat(26) }),
      await post('/organizations', { name: huge }),
    ];
    expect(cases.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
  });
});
