import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { TransactWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { call, createTables, dropTables, makeUser, scanAll, type TestUser } from './helpers';
import { handler as deals } from '../src/handlers/deals';
import { handler as contacts } from '../src/handlers/contacts';
import { tables } from '../src/shared/db/client';
import { newId } from '../src/shared/db/util';

let admin: TestUser; let rep: TestUser; let rep2: TestUser; let viewer: TestUser;
const stagesOf = (p: any): { id: string; name: string }[] => p.stages;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep'); rep2 = await makeUser('rep'); viewer = await makeUser('viewer');
});
afterAll(dropTables);

async function makePipeline(stageNames: string[] = ['Qualified', 'Proposal', 'Won stage']) {
  return (await call(deals, admin, 'POST', '/pipelines', { name: `Pipe-${newId()}`, stages: stageNames.map((name) => ({ name })) })).body;
}

describe('deal product-free schema and API', () => {
  it('never returns a products field, and the products route no longer exists', async () => {
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'No products', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, value: { amount: 500, currency: 'USD' } })).body;
    expect(deal.products).toBeUndefined();
    expect(deal.value).toEqual({ amount: 500, currency: 'USD' });
    const fetched = (await call(deals, admin, 'GET', `/deals/${deal.id}`)).body;
    expect(fetched.products).toBeUndefined();
    const res = await call(deals, admin, 'PUT', `/deals/${deal.id}/products`, { products: [] });
    expect([404, 405]).toContain(res.status);
    const raw = (await scanAll(tables.deals)).find((d) => d.id === deal.id);
    expect(raw?.products).toBeUndefined();
  });
  it('keeps the deal amount/currency behavior independent of any product concept', async () => {
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Plain value', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    expect(deal.value).toEqual({ amount: 0, currency: 'USD' });
    const updated = await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { value: { amount: 1234.5, currency: 'EUR' }, version: deal.version });
    expect(updated.body.value).toEqual({ amount: 1234.5, currency: 'EUR' });
  });
});

describe('deal CRUD', () => {
  it('creates, reads, lists, updates and soft-deletes a deal', async () => {
    const pipeline = await makePipeline();
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'DealCo' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Dana', organizationId: org.id })).body;
    const created = await call(deals, admin, 'POST', '/deals', { title: 'New biz', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, contactId: contact.id, value: { amount: 999, currency: 'USD' } });
    expect(created.status).toBe(201);
    const deal = created.body;
    expect(deal.organizationId).toBe(org.id);
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body.openDealsCount).toBe(1);

    const got = await call(deals, admin, 'GET', `/deals/${deal.id}`);
    expect(got.body).toMatchObject({ title: 'New biz', contact: { id: contact.id }, organization: { id: org.id } });

    const listed = await call(deals, admin, 'GET', '/deals');
    expect(listed.body.items.map((d: any) => d.id)).toContain(deal.id);

    const patched = await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { title: 'Renamed biz', version: deal.version });
    expect(patched.body.title).toBe('Renamed biz');

    const del = await call(deals, admin, 'DELETE', `/deals/${deal.id}`);
    expect(del.status).toBe(200);
    expect((await call(deals, admin, 'GET', `/deals/${deal.id}`)).status).toBe(404);
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body.openDealsCount).toBe(0);
    const events = await scanAll(tables.events);
    expect(events.some((e) => e.entityId === deal.id && e.type === 'deleted')).toBe(true);
  });

  it('rejects missing or invalid contact/organization references', async () => {
    const pipeline = await makePipeline();
    const missing = '0'.repeat(26);
    const badContact = await call(deals, admin, 'POST', '/deals', { title: 'Bad', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, contactId: missing });
    expect(badContact.status).toBe(404);
    const badStage = await call(deals, admin, 'POST', '/deals', { title: 'Bad stage', pipelineId: pipeline.id, stageId: missing });
    expect(badStage.status).toBe(400);
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'ok', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    const badPatch = await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { organizationId: missing, version: deal.version });
    expect(badPatch.status).toBe(404);
  });

  it('dedupes participantIds against the primary contact and allows explicit null updates', async () => {
    const pipeline = await makePipeline();
    const c1 = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Primary' })).body;
    const c2 = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Guest' })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Participants', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, contactId: c1.id, participantIds: [c1.id, c2.id] })).body;
    expect(deal.participantIds).toEqual([c2.id]);
    const cleared = await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { contactId: null, version: deal.version });
    expect(cleared.body.contactId).toBeNull();
  });

  it('enforces permissions: viewers read only, reps can write but only delete their own', async () => {
    const pipeline = await makePipeline();
    expect((await call(deals, viewer, 'GET', '/deals')).status).toBe(200);
    expect((await call(deals, viewer, 'POST', '/deals', { title: 'nope', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).status).toBe(403);
    const adminDeal = (await call(deals, admin, 'POST', '/deals', { title: 'Admins', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    expect((await call(deals, rep, 'DELETE', `/deals/${adminDeal.id}`)).status).toBe(403);
    const repDeal = (await call(deals, rep, 'POST', '/deals', { title: 'Reps', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    expect((await call(deals, rep, 'DELETE', `/deals/${repDeal.id}`)).status).toBe(200);
  });

  it('a rep cannot delete a deal owned by another rep', async () => {
    const pipeline = await makePipeline();
    const ownedByRep = (await call(deals, rep, 'POST', '/deals', { title: 'Rep owned', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    expect((await call(deals, rep2, 'DELETE', `/deals/${ownedByRep.id}`)).status).toBe(403);
    expect((await call(deals, rep, 'DELETE', `/deals/${ownedByRep.id}`)).status).toBe(200);
  });
});

describe('deal board, totals, sorting, filtering, pagination, closed deals', () => {
  it('computes per-stage totals grouped by currency, paginates with load-more, and separates closed deals', async () => {
    const pipeline = await makePipeline(['Stage A', 'Stage B']);
    const [a] = stagesOf(pipeline);
    for (let i = 0; i < 3; i++) await call(deals, admin, 'POST', '/deals', { title: `USD ${i}`, pipelineId: pipeline.id, stageId: a!.id, value: { amount: 100, currency: 'USD' } });
    for (let i = 0; i < 2; i++) await call(deals, admin, 'POST', '/deals', { title: `EUR ${i}`, pipelineId: pipeline.id, stageId: a!.id, value: { amount: 50, currency: 'EUR' } });

    const page1 = await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: pipeline.id, stageId: a!.id, limit: '3' });
    const col = page1.body.columns[0];
    expect(col.totals).toEqual({ count: 5, byCurrency: { USD: 300, EUR: 100 } });
    expect(col.deals).toHaveLength(3);
    expect(col.nextCursor).toBeTruthy();
    const page2 = await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: pipeline.id, stageId: a!.id, limit: '3', cursor: col.nextCursor });
    expect(page2.body.columns[0].deals).toHaveLength(2);

    const won = (await call(deals, admin, 'POST', '/deals', { title: 'To win', pipelineId: pipeline.id, stageId: a!.id, value: { amount: 10, currency: 'USD' } })).body;
    await call(deals, admin, 'POST', `/deals/${won.id}/won`);
    const withClosed = await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: pipeline.id, showClosed: 'true' });
    expect(withClosed.body.closed.won.deals.map((d: any) => d.id)).toContain(won.id);
    const withoutClosed = await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: pipeline.id });
    expect(withoutClosed.body.closed).toBeUndefined();
    const stageAAfterWin = withoutClosed.body.columns.find((c: any) => c.stage.id === a!.id);
    expect(stageAAfterWin.deals.map((d: any) => d.id)).not.toContain(won.id);
  });

  it('filters by ownerId and label on list and board', async () => {
    const pipeline = await makePipeline();
    const d1 = (await call(deals, admin, 'POST', '/deals', { title: 'Owned by rep', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, ownerId: rep.user.id })).body;
    await call(deals, admin, 'POST', '/deals', { title: 'Owned by admin', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id });
    const filtered = await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: pipeline.id, ownerId: rep.user.id });
    const col = filtered.body.columns[0];
    expect(col.deals.map((d: any) => d.id)).toEqual([d1.id]);
    expect(col.totals.count).toBe(1);
  });
});

describe('pipelines and stages', () => {
  it('creates, updates, reorders and deletes pipelines', async () => {
    const p1 = await makePipeline(['One']);
    const p2 = await makePipeline(['Two']);
    const reordered = await call(deals, admin, 'POST', '/pipelines/reorder', { ids: [p2.id, p1.id] });
    const ordersOfInterest = reordered.body.items.filter((p: any) => p.id === p1.id || p.id === p2.id).sort((a: any, b: any) => a.order - b.order);
    expect(ordersOfInterest.map((p: any) => p.id)).toEqual([p2.id, p1.id]);
    const updated = await call(deals, admin, 'PATCH', `/pipelines/${p1.id}`, { name: 'Renamed' });
    expect(updated.body.name).toBe('Renamed');
    expect((await call(deals, admin, 'DELETE', `/pipelines/${p1.id}`)).status).toBe(200);
    expect((await call(deals, admin, 'GET', '/pipelines')).body.items.map((p: any) => p.id)).not.toContain(p1.id);
  });

  it('refuses to delete a pipeline with open or closed deals, and refuses an empty/duplicate reorder list gracefully', async () => {
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Keeps pipeline alive', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    expect((await call(deals, admin, 'DELETE', `/pipelines/${pipeline.id}`)).status).toBe(409);
    await call(deals, admin, 'POST', `/deals/${deal.id}/move`, { stageId: stagesOf(pipeline)[2]!.id });
    await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    expect((await call(deals, admin, 'DELETE', `/pipelines/${pipeline.id}`)).status).toBe(409);
    const reorder = await call(deals, admin, 'POST', '/pipelines/reorder', { ids: [] });
    expect(reorder.status).toBe(200);
    expect(reorder.body.items.length).toBeGreaterThan(0);
  });

  it('rejects an unknown stage id in a stage-list update and validates target-of-move belongs to the same pipeline', async () => {
    const pipeline = await makePipeline();
    const other = await makePipeline(['Other stage']);
    const badStageId = await call(deals, admin, 'PUT', `/pipelines/${pipeline.id}/stages`, { stages: [{ id: newId(), name: 'Ghost' }] });
    expect(badStageId.status).toBe(400);
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Cross pipeline', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    const crossMove = await call(deals, admin, 'POST', `/deals/${deal.id}/move`, { stageId: stagesOf(other)[0]!.id, pipelineId: pipeline.id });
    expect(crossMove.status).toBe(400);
  });

  it('removing the last stage of a pipeline is rejected by schema minimum', async () => {
    const pipeline = await makePipeline(['Only stage']);
    const res = await call(deals, admin, 'PUT', `/pipelines/${pipeline.id}/stages`, { stages: [] });
    expect(res.status).toBe(400);
  });

  it('requires permission to manage pipelines/stages', async () => {
    const pipeline = await makePipeline();
    expect((await call(deals, viewer, 'PUT', `/pipelines/${pipeline.id}/stages`, { stages: [{ name: 'x' }] })).status).toBe(403);
    expect((await call(deals, rep, 'POST', '/pipelines', { name: 'Nope' })).status).toBe(403);
    expect((await call(deals, viewer, 'GET', '/pipelines')).status).toBe(200);
  });
});

describe('deal movement', () => {
  it('moves a deal within a pipeline and rejects moving a closed deal', async () => {
    const pipeline = await makePipeline();
    const [a, b] = stagesOf(pipeline);
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Movable', pipelineId: pipeline.id, stageId: a!.id })).body;
    const moved = await call(deals, admin, 'POST', `/deals/${deal.id}/move`, { stageId: b!.id });
    expect(moved.body.stageId).toBe(b!.id);
    await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    const blocked = await call(deals, admin, 'POST', `/deals/${deal.id}/move`, { stageId: a!.id });
    expect(blocked.status).toBe(400);
  });

  it('rejects moving to a stage id that does not belong to the target pipeline', async () => {
    const pipeline = await makePipeline();
    const other = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Wrong target', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    const res = await call(deals, admin, 'POST', `/deals/${deal.id}/move`, { stageId: stagesOf(other)[0]!.id });
    expect(res.status).toBe(400);
  });
});

describe('won/lost/reopen transitions, reasons, counters, concurrency', () => {
  it('wins a deal, bumps counters, records the event, then reopens', async () => {
    const pipeline = await makePipeline();
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'WinCo' })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Will win', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, organizationId: org.id, value: { amount: 777, currency: 'USD' } })).body;
    const won = await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    expect(won.body).toMatchObject({ status: 'won' });
    expect(won.body.wonAt).toBeTruthy();
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body).toMatchObject({ openDealsCount: 0, closedDealsCount: 1 });
    const events = await scanAll(tables.events);
    expect(events.some((e) => e.entityId === deal.id && e.type === 'deal_won')).toBe(true);
    const reopened = await call(deals, admin, 'POST', `/deals/${deal.id}/reopen`);
    expect(reopened.body.status).toBe('open');
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body).toMatchObject({ openDealsCount: 1, closedDealsCount: 0 });
  });

  it('marks a deal lost with a reason and refuses to win an already-lost deal', async () => {
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Will lose', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    const lost = await call(deals, admin, 'POST', `/deals/${deal.id}/lost`, { reason: 'Too expensive' });
    expect(lost.body).toMatchObject({ status: 'lost', lostReason: 'Too expensive' });
    const blocked = await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    expect(blocked.status).toBe(409);
  });

  it('treats a repeated won request as a no-op returning the same state', async () => {
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Idempotent win', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    const first = await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    const second = await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    expect(second.status).toBe(200);
    expect(second.body.version).toBe(first.body.version);
    const events = (await scanAll(tables.events)).filter((e) => e.entityId === deal.id && e.type === 'deal_won');
    expect(events).toHaveLength(1);
  });

  it('rejects a stale version on won/lost/reopen and on move', async () => {
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Stale ops', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    const staleVersion = deal.version;
    await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { title: 'bump version', version: deal.version });
    const staleWon = await call(deals, admin, 'POST', `/deals/${deal.id}/won`, { version: staleVersion });
    expect(staleWon.status).toBe(409); expect(staleWon.body.error).toBe('conflict');
    const staleMove = await call(deals, admin, 'POST', `/deals/${deal.id}/move`, { stageId: stagesOf(pipeline)[1]!.id, version: staleVersion });
    expect(staleMove.status).toBe(409);
    const current = (await call(deals, admin, 'GET', `/deals/${deal.id}`)).body;
    const staleLost = await call(deals, admin, 'POST', `/deals/${deal.id}/lost`, { version: staleVersion });
    expect(staleLost.status).toBe(409);
    await call(deals, admin, 'POST', `/deals/${deal.id}/won`, { version: current.version });
    const staleReopen = await call(deals, admin, 'POST', `/deals/${deal.id}/reopen`, { version: staleVersion });
    expect(staleReopen.status).toBe(409);
  });

  it('under two concurrent won requests on the same version, exactly one succeeds and the other reports a conflict', async () => {
    const pipeline = await makePipeline();
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'RaceCo' })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Race', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, organizationId: org.id })).body;
    const [r1, r2] = await Promise.all([
      call(deals, admin, 'POST', `/deals/${deal.id}/won`, { version: deal.version }),
      call(deals, admin, 'POST', `/deals/${deal.id}/won`, { version: deal.version }),
    ]);
    const statuses = [r1.status, r2.status].sort();

    expect(statuses).toEqual([200, 409]);
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body).toMatchObject({ openDealsCount: 0, closedDealsCount: 1 });
    const events = (await scanAll(tables.events)).filter((e) => e.entityId === deal.id && e.type === 'deal_won');
    expect(events).toHaveLength(1);
    expect((await call(deals, admin, 'GET', `/deals/${deal.id}`)).body.status).toBe('won');
  });

  it('protects won/lost/reopen/move against a concurrent race even when the client sends no version', async () => {
    const pipeline = await makePipeline();
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'NoVersionWonCo' })).body;
    const wonDeal = (await call(deals, admin, 'POST', '/deals', { title: 'No-version won race', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, organizationId: org.id })).body;
    const [w1, w2] = await Promise.all([
      call(deals, admin, 'POST', `/deals/${wonDeal.id}/won`),
      call(deals, admin, 'POST', `/deals/${wonDeal.id}/won`),
    ]);
    expect([w1.status, w2.status].sort()).toEqual([200, 409]);
    expect((await call(deals, admin, 'GET', `/deals/${wonDeal.id}`)).body.status).toBe('won');
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body).toMatchObject({ openDealsCount: 0, closedDealsCount: 1 });
    expect((await scanAll(tables.events)).filter((e) => e.entityId === wonDeal.id && e.type === 'deal_won')).toHaveLength(1);

    const lostDeal = (await call(deals, admin, 'POST', '/deals', { title: 'No-version lost race', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, organizationId: org.id })).body;
    const [l1, l2] = await Promise.all([
      call(deals, admin, 'POST', `/deals/${lostDeal.id}/lost`, { reason: 'a' }),
      call(deals, admin, 'POST', `/deals/${lostDeal.id}/lost`, { reason: 'b' }),
    ]);
    expect([l1.status, l2.status].sort()).toEqual([200, 409]);
    expect((await call(deals, admin, 'GET', `/deals/${lostDeal.id}`)).body.status).toBe('lost');
    expect((await scanAll(tables.events)).filter((e) => e.entityId === lostDeal.id && e.type === 'deal_lost')).toHaveLength(1);

    const reopenDeal = (await call(deals, admin, 'POST', '/deals', { title: 'No-version reopen race', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, organizationId: org.id })).body;
    await call(deals, admin, 'POST', `/deals/${reopenDeal.id}/won`);
    const [r1, r2] = await Promise.all([
      call(deals, admin, 'POST', `/deals/${reopenDeal.id}/reopen`),
      call(deals, admin, 'POST', `/deals/${reopenDeal.id}/reopen`),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect((await call(deals, admin, 'GET', `/deals/${reopenDeal.id}`)).body.status).toBe('open');
    expect((await scanAll(tables.events)).filter((e) => e.entityId === reopenDeal.id && e.type === 'status_changed')).toHaveLength(1);

    const moveDeal = (await call(deals, admin, 'POST', '/deals', { title: 'No-version move race', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, organizationId: org.id })).body;
    const [m1, m2] = await Promise.all([
      call(deals, admin, 'POST', `/deals/${moveDeal.id}/move`, { stageId: stagesOf(pipeline)[1]!.id }),
      call(deals, admin, 'POST', `/deals/${moveDeal.id}/move`, { stageId: stagesOf(pipeline)[2]!.id }),
    ]);
    expect([m1.status, m2.status].sort()).toEqual([200, 409]);
    const finalStageId = (await call(deals, admin, 'GET', `/deals/${moveDeal.id}`)).body.stageId;
    expect([stagesOf(pipeline)[1]!.id, stagesOf(pipeline)[2]!.id]).toContain(finalStageId);
    expect((await scanAll(tables.events)).filter((e) => e.entityId === moveDeal.id && e.type === 'stage_changed')).toHaveLength(1);
  });

  it('does not update counters or write an event when a status transaction fails', async () => {
    const pipeline = await makePipeline();
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'FailCo' })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Will fail to win', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, organizationId: org.id })).body;
    const realSend = DynamoDBDocumentClient.prototype.send;
    const spy = vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockImplementation(function (this: unknown, command: unknown, ...rest: unknown[]) {
      if (command instanceof TransactWriteCommand) return Promise.reject(new Error('simulated DynamoDB outage'));
      return (realSend as unknown as (...a: unknown[]) => Promise<unknown>).call(this, command, ...rest);
    } as typeof realSend);
    try {
      const res = await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      spy.mockRestore();
    }
    const after = (await call(deals, admin, 'GET', `/deals/${deal.id}`)).body;
    expect(after.status).toBe('open');
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body).toMatchObject({ openDealsCount: 1, closedDealsCount: 0 });
    const events = (await scanAll(tables.events)).filter((e) => e.entityId === deal.id && e.type === 'deal_won');
    expect(events).toHaveLength(0);
  });
});

describe('atomic stage edits: happy path and failure injection', () => {
  it('moves deals out of a removed stage and saves the new stage list atomically in one transaction', async () => {
    const pipeline = await makePipeline(['A', 'B', 'C']);
    const [a, b] = stagesOf(pipeline);
    const d1 = (await call(deals, admin, 'POST', '/deals', { title: 'd1', pipelineId: pipeline.id, stageId: a!.id })).body;
    const d2 = (await call(deals, admin, 'POST', '/deals', { title: 'd2', pipelineId: pipeline.id, stageId: a!.id })).body;
    const res = await call(deals, admin, 'PUT', `/pipelines/${pipeline.id}/stages`, {
      stages: [{ id: b!.id, name: 'B renamed' }], moveDealsTo: { [a!.id]: b!.id },
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('complete');
    expect(res.body.stages).toHaveLength(1);
    expect((await call(deals, admin, 'GET', `/deals/${d1.id}`)).body.stageId).toBe(b!.id);
    expect((await call(deals, admin, 'GET', `/deals/${d2.id}`)).body.stageId).toBe(b!.id);
    const rawStages = (await scanAll(tables.pipelines)).filter((s) => s.pipelineId === pipeline.id && s.entityType === 'Stage');
    expect(rawStages.map((s) => s.id)).toEqual([b!.id]);
  });

  it('refuses a stage removal with deals and no moveDealsTo target, or a target outside the pipeline', async () => {
    const pipeline = await makePipeline(['A', 'B']);
    const other = await makePipeline(['Outside']);
    const [a, b] = stagesOf(pipeline);
    await call(deals, admin, 'POST', '/deals', { title: 'stuck', pipelineId: pipeline.id, stageId: a!.id });
    const noTarget = await call(deals, admin, 'PUT', `/pipelines/${pipeline.id}/stages`, { stages: [{ id: b!.id, name: 'B' }] });
    expect(noTarget.status).toBe(409);
    const crossPipelineTarget = await call(deals, admin, 'PUT', `/pipelines/${pipeline.id}/stages`, { stages: [{ id: b!.id, name: 'B' }], moveDealsTo: { [a!.id]: stagesOf(other)[0]!.id } });
    expect(crossPipelineTarget.status).toBe(409);
    const rawStages = (await scanAll(tables.pipelines)).filter((s) => s.pipelineId === pipeline.id && s.entityType === 'Stage');
    expect(rawStages).toHaveLength(2);
  });

  it('leaves pipeline and deal state consistent when a batch transaction fails partway through a large stage removal', async () => {
    const pipeline = await makePipeline(['Big', 'Target']);
    const [big, target] = stagesOf(pipeline);
    const count = 12;
    const createdIds: string[] = [];
    for (let i = 0; i < count; i++) {
      const d = (await call(deals, admin, 'POST', '/deals', { title: `bulk ${i}`, pipelineId: pipeline.id, stageId: big!.id })).body;
      createdIds.push(d.id);
    }
    const failAfter = 2;
    let batchCount = 0;
    const realSend = DynamoDBDocumentClient.prototype.send;
    const spy = vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockImplementation(function (this: unknown, command: unknown, ...rest: unknown[]) {
      if (command instanceof TransactWriteCommand) {
        batchCount++;
        if (batchCount === failAfter) return Promise.reject(new Error('simulated mid-migration failure'));
      }
      return (realSend as unknown as (...a: unknown[]) => Promise<unknown>).call(this, command, ...rest);
    } as typeof realSend);

    let threw = false;
    try {
      await call(deals, admin, 'PUT', `/pipelines/${pipeline.id}/stages`, { stages: [{ id: target!.id, name: 'Target' }], moveDealsTo: { [big!.id]: target!.id } });
    } catch {
      threw = true;
    } finally {
      spy.mockRestore();
    }
    void threw;

    const rawStages = (await scanAll(tables.pipelines)).filter((s) => s.pipelineId === pipeline.id && s.entityType === 'Stage');
    const stillInBig = (await Promise.all(createdIds.map((id) => call(deals, admin, 'GET', `/deals/${id}`)))).map((r) => r.body);
    const inBig = stillInBig.filter((d) => d.stageId === big!.id).length;
    const inTarget = stillInBig.filter((d) => d.stageId === target!.id).length;
    expect(inBig + inTarget).toBe(count);

    if (rawStages.length === 1) {
      expect(inBig).toBe(0);
      expect(inTarget).toBe(count);
    } else {
      expect(rawStages.map((s) => s.id).sort()).toEqual([big!.id, target!.id].sort());
    }

    const retry = await call(deals, admin, 'PUT', `/pipelines/${pipeline.id}/stages`, { stages: [{ id: target!.id, name: 'Target' }], moveDealsTo: { [big!.id]: target!.id } });
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe('complete');
    const afterRetry = (await Promise.all(createdIds.map((id) => call(deals, admin, 'GET', `/deals/${id}`)))).map((r) => r.body);
    expect(afterRetry.every((d) => d.stageId === target!.id)).toBe(true);
    const finalStages = (await scanAll(tables.pipelines)).filter((s) => s.pipelineId === pipeline.id && s.entityType === 'Stage');
    expect(finalStages.map((s) => s.id)).toEqual([target!.id]);
  });
});

describe('relationships: contact, participant, organization maintenance', () => {
  it('keeps relation rows and counters in sync as contact/org/participants change', async () => {
    const pipeline = await makePipeline();
    const org1 = (await call(contacts, admin, 'POST', '/organizations', { name: 'Org1' })).body;
    const org2 = (await call(contacts, admin, 'POST', '/organizations', { name: 'Org2' })).body;
    const c1 = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'C1', organizationId: org1.id })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Rel deal', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, contactId: c1.id })).body;
    expect((await call(contacts, admin, 'GET', `/organizations/${org1.id}`)).body.openDealsCount).toBe(1);
    const moved = await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { organizationId: org2.id, version: deal.version });
    expect(moved.body.organizationId).toBe(org2.id);
    expect((await call(contacts, admin, 'GET', `/organizations/${org1.id}`)).body.openDealsCount).toBe(0);
    expect((await call(contacts, admin, 'GET', `/organizations/${org2.id}`)).body.openDealsCount).toBe(1);
    const linked = await call(deals, admin, 'GET', '/deals', undefined, { contactId: c1.id });
    expect(linked.body.items.map((d: any) => d.id)).toContain(deal.id);
  });

  it('lists deals by direct vs participant link type for a contact', async () => {
    const pipeline = await makePipeline();
    const primary = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Primary2' })).body;
    const guest = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Guest2' })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Link types', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, contactId: primary.id, participantIds: [guest.id] })).body;
    const direct = await call(deals, admin, 'GET', '/deals', undefined, { contactId: primary.id, linkType: 'direct' });
    expect(direct.body.items.map((d: any) => d.id)).toEqual([deal.id]);
    const asParticipant = await call(deals, admin, 'GET', '/deals', undefined, { contactId: guest.id, linkType: 'participant' });
    expect(asParticipant.body.items.map((d: any) => d.id)).toEqual([deal.id]);
    const wrongLinkType = await call(deals, admin, 'GET', '/deals', undefined, { contactId: guest.id, linkType: 'direct' });
    expect(wrongLinkType.body.items).toHaveLength(0);
    const invalidCombo = await call(deals, admin, 'GET', '/deals', undefined, { linkType: 'direct' });
    expect(invalidCombo.status).toBe(400);
  });

  it('removes relation rows and decrements counters on soft delete', async () => {
    const pipeline = await makePipeline();
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'DelCo' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'DelContact', organizationId: org.id })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'To delete', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, contactId: contact.id, organizationId: org.id })).body;
    await call(deals, admin, 'DELETE', `/deals/${deal.id}`);
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body.openDealsCount).toBe(0);
    const linked = await call(deals, admin, 'GET', '/deals', undefined, { contactId: contact.id });
    expect(linked.body.items.map((d: any) => d.id)).not.toContain(deal.id);
  });
});

describe('input validation hardening', () => {
  const missing = '0'.repeat(26);
  it('rejects whitespace titles, negative values, unknown owner/participants/followers and bad dates on create', async () => {
    const pipeline = await makePipeline(); const base = { pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id };
    const post = (extra: object) => call(deals, admin, 'POST', '/deals', { title: 'x', ...base, ...extra });
    expect((await post({ title: '    ' })).status).toBe(400);
    expect((await post({ value: { amount: -5, currency: 'USD' } })).status).toBe(400);
    expect((await post({ expectedCloseDate: '2027-13-45' })).status).toBe(400);
    expect((await post({ ownerId: missing })).status).toBe(404);
    expect((await post({ participantIds: [missing] })).status).toBe(404);
    expect((await post({ followerIds: [missing] })).status).toBe(404);
    expect((await post({ value: { amount: 0, currency: 'usd' } })).body.value.currency).toBe('USD');
  });
  it('validates sourceChannelId, ownerId and participants on update too', async () => {
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'ok', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id })).body;
    const patch = (b: object) => call(deals, admin, 'PATCH', `/deals/${deal.id}`, b);
    expect((await patch({ sourceChannelId: missing })).status).toBe(400);
    expect((await patch({ ownerId: missing })).status).toBe(404);
    expect((await patch({ participantIds: [missing] })).status).toBe(404);
    expect((await patch({ title: '   ' })).status).toBe(400);
  });
  it('rejects a corrupted pagination cursor with 400', async () => {
    expect((await call(deals, admin, 'GET', '/deals', undefined, { cursor: '%%bad' })).status).toBe(400);
    expect((await call(deals, admin, 'GET', '/deals', undefined, { cursor: 'bm90LWpzb24' })).status).toBe(400);
  });
  it('validates pipeline channel, duplicate stage names/ids and reorder lists', async () => {
    expect((await call(deals, admin, 'POST', '/pipelines', { name: 'P', defaultChannelId: missing })).status).toBe(400);
    expect((await call(deals, admin, 'POST', '/pipelines', { name: 'P', stages: [{ name: 'Same' }, { name: ' same ' }] })).status).toBe(400);
    const p = await makePipeline(['A', 'B']); const [a] = stagesOf(p);
    expect((await call(deals, admin, 'PATCH', `/pipelines/${p.id}`, { defaultChannelId: missing })).status).toBe(400);
    expect((await call(deals, admin, 'PUT', `/pipelines/${p.id}/stages`, { stages: [{ id: a!.id, name: 'A' }, { id: a!.id, name: 'A2' }] })).status).toBe(400);
    expect((await call(deals, admin, 'PUT', `/pipelines/${p.id}/stages`, { stages: [{ name: 'X' }, { name: 'x' }] })).status).toBe(400);
    expect((await call(deals, admin, 'POST', '/pipelines/reorder', { ids: [p.id, p.id] })).status).toBe(400);
  });
  it('a partial reorder keeps orders unique and contiguous', async () => {
    const p1 = await makePipeline(['One']); const p2 = await makePipeline(['Two']);
    const res = await call(deals, admin, 'POST', '/pipelines/reorder', { ids: [p2.id] });
    expect(res.status).toBe(200);
    const orders = res.body.items.map((x: any) => x.order).sort((x: number, y: number) => x - y);
    expect(orders).toEqual(orders.map((_: number, i: number) => i));
    expect(res.body.items.find((x: any) => x.id === p2.id).order).toBe(0);
    expect(res.body.items.some((x: any) => x.id === p1.id)).toBe(true);
  });

  it('a full reorder [Y, X] gives Y order 0 and X order 1', async () => {
    const x = await makePipeline(['X1']); const y = await makePipeline(['Y1']);
    const res = await call(deals, admin, 'POST', '/pipelines/reorder', { ids: [y.id, x.id] });
    expect(res.status).toBe(200);
    expect(res.body.items.find((p: any) => p.id === y.id).order).toBe(0);
    expect(res.body.items.find((p: any) => p.id === x.id).order).toBe(1);
  });

  it('a very long search q is a 200, not a 500', async () => {
    const res = await call(deals, admin, 'GET', '/deals', undefined, { q: 'q'.repeat(3000) });
    expect(res.status).toBe(200);
  });

  it('swapping the primary contact removes it from participants', async () => {
    const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(async (n) => (await call(contacts, admin, 'POST', '/contacts', { firstName: `Swap${n}` })).body));
    const pipeline = await makePipeline();
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Swap primary', pipelineId: pipeline.id, stageId: stagesOf(pipeline)[0]!.id, value: { amount: 1, currency: 'USD' }, contactId: a.id, participantIds: [b.id, c.id] })).body;
    const patched = await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { contactId: c.id, version: deal.version });
    expect(patched.status).toBe(200);
    expect(patched.body.contactId).toBe(c.id);
    expect(patched.body.participantIds).toEqual([b.id]);
  });
});

afterEach(() => vi.restoreAllMocks());
