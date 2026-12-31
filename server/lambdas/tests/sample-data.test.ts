import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, scanAll, type TestUser } from './helpers';
import { handler as sample } from '../src/handlers/sample-data';
import { handler as deals } from '../src/handlers/deals';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as leads } from '../src/handlers/leads';
import { handler as projects } from '../src/handlers/projects';
import { handler as insights } from '../src/handlers/insights';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { tables } from '../src/shared/db/client';
import { provisionTenantDefaults } from '../src/shared/domain/tenants';
import { markSamplePending } from '../src/shared/domain/sample-data';
import { applyEvent } from '../src/handlers/background/aggregator';
import { CrmEvent } from '../src/shared/types/event';

// A new company opens Salesync to example records everywhere; a company admin removes them all with one click.
let admin: TestUser; let rep: TestUser;
beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep');
  await runWithTenant('test-tenant', async () => { await provisionTenantDefaults(); await markSamplePending(); });
});
afterAll(dropTables);

/** Stands in for the aggregator, which in AWS adds every new event to the Insights counts. */
async function aggregate() {
  for (const raw of await scanAll(tables.events)) {
    const e = CrmEvent.safeParse(raw);
    if (e.success) await runWithTenant(String(raw.tenantId), () => applyEvent(e.data));
  }
}
const items = async (h: typeof deals, path: string) => (await call(h, admin, 'GET', path, undefined, { limit: '100' })).body.items as { title?: string; name?: string }[];

describe('sample data', () => {
  it('the first open makes example records on every main screen', async () => {
    const res = await call(sample, rep, 'GET', '/sample-data');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ready', canClear: false });
    expect(res.body.count).toBeGreaterThan(30);

    const dealList = await items(deals, '/deals');
    expect(dealList.length).toBe(5);
    expect(dealList.every((d) => d.title!.startsWith('[Sample]'))).toBe(true);
    expect((await items(contacts, '/contacts')).length).toBe(6);
    expect((await items(contacts, '/organizations')).length).toBe(4);
    expect((await items(leads, '/leads')).length).toBe(3);
    const board = (await call(projects, admin, 'GET', '/project-board')).body.columns as { name: string; cards: unknown[] }[];
    expect(board.map((c) => c.name)).toEqual(['Planned', 'In progress', 'Delivered']);
    expect(board.flatMap((c) => c.cards).length).toBe(2);

    // A second open does not make them again.
    const again = await call(sample, admin, 'GET', '/sample-data');
    expect(again.body).toMatchObject({ status: 'ready', canClear: true, count: res.body.count });
    expect((await items(deals, '/deals')).length).toBe(5);
  });

  it('Insights shows the sample outreach and deals, and loses them when cleared', async () => {
    await aggregate();
    const before = (await call(insights, admin, 'GET', '/insights/overview')).body.totals;
    expect(before).toMatchObject({ reached: 6, replies: 3, leadsCreated: 3, dealsCreated: 5, dealsWon: 1, dealsLost: 1, wonValue: 15000 });
  });

  it('only a company admin can clear it', async () => {
    expect((await call(sample, rep, 'DELETE', '/sample-data')).status).toBe(403);
  });

  it('clearing removes every sample record and its counts, keeps real records and the board columns', async () => {
    const real = await call(contacts, admin, 'POST', '/contacts', { firstName: 'Real', lastName: 'Person' });
    expect(real.status).toBe(201);

    const res = await call(sample, admin, 'DELETE', '/sample-data');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cleared', canClear: false });

    expect(await items(deals, '/deals')).toEqual([]);
    expect(await items(leads, '/leads')).toEqual([]);
    expect(await items(contacts, '/organizations')).toEqual([]);
    expect((await items(contacts, '/contacts')).map((c) => c.name)).toEqual(['Real Person']);
    const board = (await call(projects, admin, 'GET', '/project-board')).body.columns as { name: string; cards: unknown[] }[];
    expect(board.length).toBe(3);
    expect(board.flatMap((c) => c.cards)).toEqual([]);

    const after = (await call(insights, admin, 'GET', '/insights/overview')).body.totals;
    expect(after).toMatchObject({ reached: 0, replies: 0, leadsCreated: 0, dealsCreated: 0, dealsWon: 0, dealsLost: 0, wonValue: 0, meetingsBooked: 0 });

    // Clearing again, or opening again, changes nothing.
    expect((await call(sample, admin, 'DELETE', '/sample-data')).body.status).toBe('cleared');
    await aggregate();   // the aggregator never counts an event twice, and the take-back is not repeated
    expect((await call(insights, admin, 'GET', '/insights/overview')).body.totals).toMatchObject({ reached: 0, dealsCreated: 0 });
    expect((await call(sample, rep, 'GET', '/sample-data')).body).toMatchObject({ status: 'cleared', count: expect.any(Number), canClear: false });
  });
});

describe('a company without sample data (the platform, or one made before this existed)', () => {
  it('reports none and has nothing to clear', async () => {
    const roles = await runWithTenant('other-tenant', () => provisionTenantDefaults());
    const other = { user: { ...admin.user, tenantId: 'other-tenant' }, roleId: roles.admin! };
    const res = await call(sample, other, 'GET', '/sample-data');
    expect(res.body).toMatchObject({ status: 'none', count: 0, canClear: false });
  });
});
