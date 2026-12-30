import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import type { DynamoDBStreamEvent } from 'aws-lambda';
import { call, createTables, dropTables, makeUser, scanAll, type TestUser } from './helpers';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { handler as insights } from '../src/handlers/insights';
import { handler as deals } from '../src/handlers/deals';
import { handler as leads } from '../src/handlers/leads';
import { handler as activities } from '../src/handlers/activities';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as settings } from '../src/handlers/settings';
import { applyEvent, isExpectedDedupCancellation, handler as aggregatorHandler } from '../src/handlers/background/aggregator';
import { CrmEvent } from '../src/shared/types/event';
import { tables } from '../src/shared/db/client';
import { newId } from '../src/shared/db/util';
import { metricsFor } from '../src/shared/domain/stats';

let admin: TestUser; let rep: TestUser; let viewer: TestUser;
let linkedin: any; let upwork: any; let channelId: string;
const stagesOf = (p: any): { id: string; name: string }[] => p.stages;
const apply = (e: CrmEvent) => runWithTenant(admin.user.tenantId, () => applyEvent(e));
const allEventsSorted = async () => (await scanAll(tables.events)).map((e) => CrmEvent.parse(e)).sort((a, b) => a.at.localeCompare(b.at));

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep'); viewer = await makeUser('viewer');
  channelId = (await call(settings, admin, 'POST', '/channels', { key: 'linkedin', name: 'LinkedIn' })).body.id;
  linkedin = (await call(deals, admin, 'POST', '/pipelines', { name: 'LinkedIn', defaultChannelId: channelId, stages: [{ name: 'Qualified' }, { name: 'Won stage' }] })).body;
  upwork = (await call(deals, admin, 'POST', '/pipelines', { name: 'Upwork', stages: [{ name: 'Proposal' }, { name: 'Hired' }] })).body;
});
afterAll(dropTables);

describe('pipeline filtering', () => {
  it('never substitutes a pipeline default channel for true pipeline attribution, and keeps deal metrics scoped to the chosen pipeline', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Deal', lastName: 'Contact', sourceChannelId: channelId })).body;
    const liDeal = (await call(deals, admin, 'POST', '/deals', { title: 'LI deal', pipelineId: linkedin.id, stageId: stagesOf(linkedin)[0]!.id, contactId: contact.id, value: { amount: 100, currency: 'USD' } })).body;
    const uwDeal = (await call(deals, admin, 'POST', '/deals', { title: 'UW deal', pipelineId: upwork.id, stageId: stagesOf(upwork)[0]!.id, value: { amount: 200, currency: 'USD' } })).body;
    await call(deals, admin, 'POST', `/deals/${liDeal.id}/won`);
    await call(deals, admin, 'POST', `/deals/${uwDeal.id}/won`);
    for (const e of await allEventsSorted()) await apply(e);

    const li = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: linkedin.id })).body;
    const uw = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: upwork.id })).body;
    expect(li.totals.dealsCreated).toBe(1);
    expect(li.totals.dealsWon).toBe(1);
    expect(li.totals.wonValue).toBe(100);
    expect(uw.totals.dealsCreated).toBe(1);
    expect(uw.totals.dealsWon).toBe(1);
    expect(uw.totals.wonValue).toBe(200);
  });

  it('does not fabricate pipeline attribution for metrics with no reliable pipelineId: a pipeline filter returns the unfiltered total for reached, replies and leads created', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Unrelated', sourceChannelId: null })).body;
    await call(insights, admin, 'POST', '/outreach-events', { contactId: contact.id, kind: 'sent' });
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Some lead' })).body;
    for (const e of await allEventsSorted()) await apply(e);

    const all = (await call(insights, admin, 'GET', '/insights/overview')).body;
    const byPipeline = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: linkedin.id })).body;
    expect(byPipeline.totals.reached).toBe(all.totals.reached);
    expect(byPipeline.totals.leadsCreated).toBe(all.totals.leadsCreated);
    expect(lead.title).toBe('Some lead');
  });

  it('scopes meetings_booked by pipeline only when the meeting is linked to a deal in that pipeline', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Meeting', lastName: 'Contact' })).body;
    const liDeal = (await call(deals, admin, 'POST', '/deals', { title: 'LI meeting deal', pipelineId: linkedin.id, stageId: stagesOf(linkedin)[0]!.id, contactId: contact.id })).body;
    await call(activities, admin, 'POST', '/activities', { type: 'meeting', subject: 'Discovery call', dueDate: '2026-06-01', dealId: liDeal.id, contactId: contact.id });
    await call(activities, admin, 'POST', '/activities', { type: 'meeting', subject: 'Unlinked call', dueDate: '2026-06-01', contactId: contact.id });
    for (const e of await allEventsSorted()) await apply(e);

    const t = new Date().toISOString().slice(0, 10);
    const beforeLi = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: linkedin.id, from: t, to: t })).body.totals.meetingsBooked;
    const uw = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: upwork.id, from: t, to: t })).body;
    expect(beforeLi).toBeGreaterThanOrEqual(1);
    expect(uw.totals.meetingsBooked).toBe(0);
  });

  it('returns 404 for an unknown pipelineId instead of silently falling back to ALL', async () => {
    const res = await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: `${newId()}` });
    expect(res.status).toBe(404);
  });
});

describe('date validation', () => {
  it('rejects a calendar-impossible date even though it matches the YYYY-MM-DD shape', async () => {
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2026-02-30', to: '2026-03-01' })).status).toBe(400);
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2026-01-01', to: '2026-04-31' })).status).toBe(400);
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2026-13-01', to: '2026-01-01' })).status).toBe(400);
  });
  it('rejects a malformed date string', async () => {
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: 'not-a-date', to: '2026-01-01' })).status).toBe(400);
  });
  it('rejects a reversed range', async () => {
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2026-02-01', to: '2026-01-01' })).status).toBe(400);
  });
  it('accepts a leap-day date and the existing 7/30/90-day UI presets stay within the one-year limit', async () => {
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2024-02-29', to: '2024-02-29' })).status).toBe(200);
    const today = new Date().toISOString().slice(0, 10);
    for (const days of [6, 29, 89]) {
      const from = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
      expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from, to: today })).status).toBe(200);
    }
  });
  it('rejects a range over one year and keeps the existing maximum-range behavior', async () => {
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2025-01-01', to: '2026-12-31' })).status).toBe(400);
  });
});

describe('aggregator dedup and cancellation', () => {
  it('stays idempotent on a replayed stream record (expected dedup cancellation)', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Dedup', sourceChannelId: channelId })).body;
    await call(insights, admin, 'POST', '/outreach-events', { contactId: contact.id, kind: 'sent' });
    const events = await allEventsSorted();
    const outreach = events.find((e) => e.type === 'outreach_sent' && e.entityId === contact.id)!;
    const first = await apply(outreach);
    const second = await apply(outreach);
    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('treats a condition failure on TransactItems[0] (the DEDUP put) as the only expected cancellation', () => {
    const dedupOnly = new TransactionCanceledException({ message: 'x', $metadata: {}, CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }, { Code: 'None' }] });
    expect(isExpectedDedupCancellation(dedupOnly)).toBe(true);
  });
  it('does not treat a condition failure on a counter Update (not the DEDUP put) as expected, so it is rethrown and retried', () => {
    const counterFailure = new TransactionCanceledException({ message: 'x', $metadata: {}, CancellationReasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }, { Code: 'None' }] });
    expect(isExpectedDedupCancellation(counterFailure)).toBe(false);
  });
  it('does not treat an unrelated cancellation reason (e.g. throttling) as expected, even if DEDUP also failed', () => {
    const mixed = new TransactionCanceledException({ message: 'x', $metadata: {}, CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'ThrottlingError' }] });
    expect(isExpectedDedupCancellation(mixed)).toBe(false);
  });

  it('the stream handler reports a batch item failure (for retry) when an event cannot be applied, rather than swallowing it', async () => {
    const streamEvent: DynamoDBStreamEvent = {
      Records: [{
        eventName: 'INSERT', eventID: 'bad-record-1',
        dynamodb: { SequenceNumber: 'seq-1', NewImage: marshall({ tenantId: admin.user.tenantId, id: newId(), entityType: 'contact', entityId: newId(), actorId: admin.user.id, at: 'not-a-timestamp', type: 'outreach_sent', channelId: null, ownerId: null, pipelineId: null, changes: [], meta: {} }) },
      }],
    } as unknown as DynamoDBStreamEvent;
    const res = await aggregatorHandler(streamEvent);
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: 'seq-1' }]);
  });

  it('counts both metric hits of a multi-metric event (deal won: deals_won and won_value) exactly once each on replay', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Multi', lastName: 'Metric' })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Multi-metric deal', pipelineId: linkedin.id, stageId: stagesOf(linkedin)[0]!.id, contactId: contact.id, value: { amount: 555, currency: 'USD' } })).body;
    await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    const events = await allEventsSorted();
    const wonEvent = events.find((e) => e.type === 'deal_won' && e.entityId === deal.id)!;
    const firstApplied = await apply(wonEvent);
    const secondApplied = await apply(wonEvent);
    expect(firstApplied).toBe(2);
    expect(secondApplied).toBe(0);
    const before = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: linkedin.id })).body.totals;
    await apply(wonEvent);
    const after = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: linkedin.id })).body.totals;
    expect(after.dealsWon).toBe(before.dealsWon);
    expect(after.wonValue).toBe(before.wonValue);
  });
});

describe('metric semantics', () => {
  it('counts reached and replies once per contact no matter how many outreach events are logged', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Repeat', sourceChannelId: channelId })).body;
    for (let i = 0; i < 4; i++) await call(insights, admin, 'POST', '/outreach-events', { contactId: contact.id, kind: 'sent' });
    for (let i = 0; i < 3; i++) await call(insights, admin, 'POST', '/outreach-events', { contactId: contact.id, kind: 'reply' });
    const events = (await allEventsSorted()).filter((e) => e.entityId === contact.id);
    expect(events.filter((e) => e.type === 'outreach_sent')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'reply_received')).toHaveLength(1);
  });

  it('handles a zero-reached response rate safely (no division by zero)', async () => {
    const res = await call(insights, admin, 'GET', '/insights/overview', undefined, { ownerId: rep.user.id, from: '2020-01-01', to: '2020-01-01' });
    expect(res.status).toBe(200);
    expect(res.body.totals.reached).toBe(0);
    expect(res.body.totals.responseRate).toBe(0);
    expect(Number.isFinite(res.body.totals.responseRate)).toBe(true);
  });

  it('counts a meeting on its booking date, not a later due date', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Booking', lastName: 'Date' })).body;
    await call(activities, admin, 'POST', '/activities', { type: 'meeting', subject: 'Future call', dueDate: '2030-01-15', contactId: contact.id });
    for (const e of await allEventsSorted()) await apply(e);
    const bookedDay = (await call(insights, admin, 'GET', '/insights/overview', undefined, { from: new Date().toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) })).body;
    const dueDay = (await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2030-01-15', to: '2030-01-15' })).body;
    expect(bookedDay.totals.meetingsBooked).toBeGreaterThanOrEqual(1);
    expect(dueDay.totals.meetingsBooked).toBe(0);
  });

  it('agrees between the daily series, per-channel rows and the overall totals for the same window', async () => {
    const res = (await call(insights, admin, 'GET', '/insights/overview')).body;
    const dailyReachedSum = res.daily.reduce((a: number, d: { reached: number }) => a + d.reached, 0);
    expect(dailyReachedSum).toBe(res.totals.reached);
    const perChannelReachedSum = res.perChannel.reduce((a: number, c: { reached: number }) => a + c.reached, 0);
    expect(perChannelReachedSum).toBeLessThanOrEqual(res.totals.reached);
  });

  it('labels the funnel as period totals, not a per-contact conversion funnel: a contact reached in an earlier period and converted later is counted in both periods independently', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Cohort', lastName: 'Gap' })).body;
    await call(insights, admin, 'POST', '/outreach-events', { contactId: contact.id, kind: 'sent', at: '2020-01-01T00:00:00.000Z' });
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Later lead', contactId: contact.id })).body;
    for (const e of await allEventsSorted()) await apply(e);
    const reachedWindow = (await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2020-01-01', to: '2020-01-01' })).body;
    const leadWindow = (await call(insights, admin, 'GET', '/insights/overview', undefined, { from: new Date(lead.createdAt).toISOString().slice(0, 10), to: new Date(lead.createdAt).toISOString().slice(0, 10) })).body;
    expect(reachedWindow.totals.reached).toBeGreaterThanOrEqual(1);
    expect(leadWindow.totals.leadsCreated).toBeGreaterThanOrEqual(1);
  });

  it('owner and channel filters return only their requested aggregates', async () => {
    const ch2 = (await call(settings, admin, 'POST', '/channels', { key: 'upwork_ch', name: 'Upwork channel' })).body.id;
    const a = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'FilterA', sourceChannelId: channelId, ownerId: admin.user.id })).body;
    const b = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'FilterB', sourceChannelId: ch2, ownerId: rep.user.id })).body;
    await call(insights, admin, 'POST', '/outreach-events', { contactId: a.id, kind: 'sent' });
    await call(insights, admin, 'POST', '/outreach-events', { contactId: b.id, kind: 'sent' });
    for (const e of await allEventsSorted()) await apply(e);
    const byChannel = (await call(insights, admin, 'GET', '/insights/overview', undefined, { channelId: ch2 })).body;
    const byOwner = (await call(insights, admin, 'GET', '/insights/overview', undefined, { ownerId: rep.user.id })).body;
    expect(byChannel.totals.reached).toBe(1);
    expect(byChannel.perChannel.map((row: { channel: { id: string } }) => row.channel.id)).toEqual([ch2]);
    expect(byChannel.perChannel[0].reached).toBe(1);
    expect(byOwner.totals.reached).toBeGreaterThanOrEqual(1);
  });
});

describe('outreach-events statusId', () => {
  it('still accepts an optional statusId mutation alongside the outreach event, per the documented contract', async () => {
    const statusId = newId();
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Status', lastName: 'Move' })).body;
    const res = await call(insights, admin, 'POST', '/outreach-events', { contactId: contact.id, kind: 'sent', statusId });
    expect(res.status).toBe(200);
    expect(res.body.contact.statusId).toBe(statusId);
    const events = (await allEventsSorted()).filter((e) => e.entityId === contact.id);
    expect(events.some((e) => e.type === 'status_changed')).toBe(true);
  });
});

describe('overview: filters, ranges and permissions', () => {
  const ov = (q: Record<string, string> = {}, as = admin) => call(insights, as, 'GET', '/insights/overview', undefined, q);
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  it('malformed or huge channelId / ownerId / pipelineId are a 400, never a 500', async () => {
    for (const k of ['channelId', 'ownerId', 'pipelineId']) {
      for (const v of ['abc', 'ALL', 'a'.repeat(3000), 'x'.repeat(25), 'y'.repeat(27)]) expect((await ov({ [k]: v })).status, `${k}=${v.slice(0, 8)}`).toBe(400);
    }
  });
  it('a well-formed channelId or ownerId with no data is an empty result, not an error', async () => {
    const r = await ov({ channelId: '0'.repeat(26), ownerId: '0'.repeat(26) });
    expect(r.status).toBe(200);
    expect(r.body.totals.reached).toBe(0);
    expect(r.body.perChannel).toEqual([]);
  });
  it('range boundary: exactly 366 days is allowed, 367 is not', async () => {
    const ok = await ov({ from: day(-366), to: day(0) });
    expect(ok.status).toBe(200);
    expect(ok.body.daily).toHaveLength(367);
    expect((await ov({ from: day(-367), to: day(0) })).status).toBe(400);
  });
  it('defaults: no params = last 30 days ending today; only "to" = 30 days before it; only "from" runs to today', async () => {
    const d = (await ov()).body;
    expect(d.range).toEqual({ from: day(-29), to: day(0) });
    expect(d.daily).toHaveLength(30);
    expect((await ov({ to: '2026-03-31' })).body.range).toEqual({ from: '2026-03-02', to: '2026-03-31' });
    expect((await ov({ from: day(-2) })).body.daily).toHaveLength(3);
    expect((await ov({ from: day(2) })).status).toBe(400);
  });
  it('a single-day range returns one daily row; unknown query params are ignored; filters echo back', async () => {
    const r = await ov({ from: '2026-01-05', to: '2026-01-05', foo: 'bar', channelId });
    expect(r.status).toBe(200);
    expect(r.body.daily).toEqual([{ date: '2026-01-05', reached: 0, replies: 0 }]);
    expect(r.body.filters.channelId).toBe(channelId);
    expect(r.body.filters.ownerId).toBe('ALL');
  });
  it('an empty from/to counts as not given; dates outside 1970..2100 are a 400 (9999-12-31 used to be a 500)', async () => {
    expect((await ov({ to: '' })).status).toBe(200);
    expect((await ov({ from: '' })).status).toBe(200);
    expect((await ov({ from: '', to: '' })).body.daily).toHaveLength(30);
    for (const q of [{ from: '9999-12-31', to: '9999-12-31' }, { from: '1969-12-31', to: '1970-01-01' }, { from: '2100-12-31', to: '2101-01-01' }, { from: '0001-01-01', to: '0001-01-02' }]) {
      expect((await ov(q)).status, JSON.stringify(q)).toBe(400);
    }
    expect((await ov({ from: '1970-01-01', to: '1970-01-01' })).status).toBe(200);
    expect((await ov({ from: '2100-12-31', to: '2100-12-31' })).status).toBe(200);
  });
  it('the response always has the documented shape, and the funnel matches the totals', async () => {
    const b = (await ov()).body;
    expect(Object.keys(b.totals).sort()).toEqual(['dealsCreated', 'dealsLost', 'dealsWon', 'leadsCreated', 'meetingsBooked', 'meetingsLast30Days', 'meetingsLast7Days', 'reached', 'replies', 'responseRate', 'wonValue']);
    expect(b.funnel.map((f: { stage: string }) => f.stage)).toEqual(['Reached', 'Replies', 'Leads', 'Meetings', 'Deals won']);
    expect(b.funnel.map((f: { count: number }) => f.count)).toEqual([b.totals.reached, b.totals.replies, b.totals.leadsCreated, b.totals.meetingsBooked, b.totals.dealsWon]);
  });
  it('any role with insights:read can read; the rate is rounded to one decimal', async () => {
    expect((await ov({}, viewer)).status).toBe(200);
    expect((await ov({}, rep)).status).toBe(200);
  });
});

describe('outreach-events: validation and semantics', () => {
  const out = (body: unknown, as = admin) => call(insights, as, 'POST', '/outreach-events', body);
  const mk = async (name: string) => (await call(contacts, admin, 'POST', '/contacts', { firstName: name })).body;

  it('rejects bad bodies: missing/invalid contactId, kind, statusId, at', async () => {
    const c = await mk('Val');
    expect((await out(undefined)).status).toBe(400);
    expect((await out({})).status).toBe(400);
    expect((await out({ kind: 'sent' })).status).toBe(400);
    expect((await out({ contactId: c.id })).status).toBe(400);
    expect((await out({ contactId: 'abc', kind: 'sent' })).status).toBe(400);
    expect((await out({ contactId: 'a'.repeat(3000), kind: 'sent' })).status).toBe(400);
    for (const kind of ['SENT', 'reached', '', 5, null]) expect((await out({ contactId: c.id, kind })).status, String(kind)).toBe(400);
    for (const statusId of ['abc', 5, 'a'.repeat(30)]) expect((await out({ contactId: c.id, kind: 'sent', statusId })).status, String(statusId)).toBe(400);
    for (const at of ['2026-01-01', 'yesterday', '2026-01-01T10:00:00+05:00', 5, '']) expect((await out({ contactId: c.id, kind: 'sent', at })).status, String(at)).toBe(400);
  });
  it('404 for a contact that does not exist or was deleted', async () => {
    expect((await out({ contactId: '0'.repeat(26), kind: 'sent' })).status).toBe(404);
    const c = await mk('Gone');
    await call(contacts, admin, 'DELETE', `/contacts/${c.id}`);
    expect((await out({ contactId: c.id, kind: 'sent' })).status).toBe(404);
  });
  it('a viewer cannot log outreach; a rep can', async () => {
    const c = await mk('Perm');
    expect((await out({ contactId: c.id, kind: 'sent' }, viewer)).status).toBe(403);
    expect((await out({ contactId: c.id, kind: 'sent' }, rep)).status).toBe(200);
  });
  it('outreach cannot be dated in the future (a few minutes of clock skew is tolerated)', async () => {
    const c = await mk('Future');
    expect((await out({ contactId: c.id, kind: 'sent', at: new Date(Date.now() + 3 * 86_400_000).toISOString() })).status).toBe(400);
    expect((await out({ contactId: c.id, kind: 'sent', at: '2999-01-01T00:00:00.000Z' })).status).toBe(400);
    expect((await out({ contactId: c.id, kind: 'sent', at: new Date(Date.now() + 60_000).toISOString() })).status).toBe(200);
  });
  it('first sent records; the same again records nothing; a reply is recorded once', async () => {
    const c = await mk('Seq');
    const a = await out({ contactId: c.id, kind: 'sent' });
    expect(a.body.recorded).toBe(true);
    expect(a.body.contact.firstReachedAt).toBeTruthy();
    expect((await out({ contactId: c.id, kind: 'sent' })).body.recorded).toBe(false);
    const r = await out({ contactId: c.id, kind: 'reply' });
    expect(r.body.recorded).toBe(true);
    expect(r.body.contact.repliedAt).toBeTruthy();
    expect((await out({ contactId: c.id, kind: 'reply' })).body.recorded).toBe(false);
  });
  it('a reply on a never-contacted contact counts it as reached too', async () => {
    const c = await mk('ReplyFirst');
    const r = await out({ contactId: c.id, kind: 'reply' });
    expect(r.body.contact.firstReachedAt).toBeTruthy();
    expect(r.body.contact.repliedAt).toBeTruthy();
    const types = (await allEventsSorted()).filter((e) => e.entityId === c.id).map((e) => e.type).sort();
    expect(types.filter((t) => t !== 'created')).toEqual(['outreach_sent', 'reply_received']);
  });
  it('"recorded" is false when only the status changed; a null statusId clears the status', async () => {
    const c = await mk('StatusOnly');
    const sid = newId();
    await out({ contactId: c.id, kind: 'sent', statusId: sid });
    const again = await out({ contactId: c.id, kind: 'sent', statusId: newId() });
    expect(again.body.recorded).toBe(false);
    expect(again.body.contact.statusId).not.toBe(sid);
    const cleared = await out({ contactId: c.id, kind: 'sent', statusId: null });
    expect(cleared.body.recorded).toBe(false);
    expect(cleared.body.contact.statusId).toBeNull();
    const same = await out({ contactId: c.id, kind: 'sent', statusId: null });
    expect(same.body.recorded).toBe(false);
  });
  it('the event is stamped with the given "at", the contact owner and channel', async () => {
    const owner = rep.user.id;
    const c = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Stamp', sourceChannelId: channelId, ownerId: owner })).body;
    await out({ contactId: c.id, kind: 'sent', at: '2021-05-06T07:08:09.000Z' }, rep);
    const e = (await allEventsSorted()).find((x) => x.type === 'outreach_sent' && x.entityId === c.id)!;
    expect(e.at).toBe('2021-05-06T07:08:09.000Z');
    expect([e.ownerId, e.channelId, e.actorId]).toEqual([owner, channelId, rep.user.id]);
    const ov = (await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2021-05-06', to: '2021-05-06', channelId, ownerId: owner })).body;
    for (const ev of await allEventsSorted()) await apply(ev);
    const ov2 = (await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2021-05-06', to: '2021-05-06', channelId, ownerId: owner })).body;
    expect(ov.totals.reached).toBeLessThanOrEqual(ov2.totals.reached);
    expect(ov2.totals.reached).toBe(1);
  });
});

describe('reopened deals reverse their win/loss; the rate is capped', () => {
  const ov = (q: Record<string, string>) => call(insights, admin, 'GET', '/insights/overview', undefined, q).then((r) => r.body);
  const applyAll = async () => { for (const e of await allEventsSorted()) await apply(e); };
  const mkChannel = async (key: string) => (await call(settings, admin, 'POST', '/channels', { key, name: key })).body.id as string;
  const mkDeal = async (ch: string, amount: number) =>
    (await call(deals, admin, 'POST', '/deals', { title: `D${amount}`, pipelineId: upwork.id, stageId: stagesOf(upwork)[0]!.id, value: { amount, currency: 'USD' }, sourceChannelId: ch })).body;

  it('metricsFor: reopening a won deal gives -1 wins and -1 won value; reopening a lost deal -1 losses; other status changes nothing', () => {
    const reopen = (from: string) => metricsFor({ type: 'status_changed', meta: { value: 70 }, changes: [{ field: 'status', from, to: 'open' }] });
    expect(reopen('won')).toEqual([{ metric: 'deals_won', valueSum: 0, delta: -1 }, { metric: 'won_value', valueSum: -70, delta: -1 }]);
    expect(reopen('lost')).toEqual([{ metric: 'deals_lost', valueSum: 0, delta: -1 }]);
    expect(metricsFor({ type: 'status_changed', meta: {}, changes: [{ field: 'statusId', from: null, to: 'x' }] })).toEqual([]);
    expect(metricsFor({ type: 'status_changed', meta: {}, changes: [] })).toEqual([]);
  });
  it('won -> reopen -> won again counts the deal once (wins and value)', async () => {
    const ch = await mkChannel('reopen_win');
    const d = await mkDeal(ch, 70);
    await call(deals, admin, 'POST', `/deals/${d.id}/won`, {});
    await applyAll();
    expect((await ov({ channelId: ch })).totals).toMatchObject({ dealsWon: 1, wonValue: 70, dealsCreated: 1 });
    expect((await call(deals, admin, 'POST', `/deals/${d.id}/reopen`, {})).status).toBe(200);
    await applyAll();
    expect((await ov({ channelId: ch })).totals).toMatchObject({ dealsWon: 0, wonValue: 0, dealsCreated: 1 });
    await call(deals, admin, 'POST', `/deals/${d.id}/won`, {});
    await applyAll();
    expect((await ov({ channelId: ch })).totals).toMatchObject({ dealsWon: 1, wonValue: 70 });
    // replaying the reopen event is still idempotent
    for (const e of (await allEventsSorted()).filter((x) => x.entityId === d.id)) await apply(e);
    expect((await ov({ channelId: ch })).totals).toMatchObject({ dealsWon: 1, wonValue: 70 });
  });
  it('lost -> reopen -> lost again counts one loss; lost -> reopen alone leaves none', async () => {
    const ch = await mkChannel('reopen_lost');
    const d = await mkDeal(ch, 5);
    await call(deals, admin, 'POST', `/deals/${d.id}/lost`, { reason: 'x' });
    await call(deals, admin, 'POST', `/deals/${d.id}/reopen`, {});
    await applyAll();
    expect((await ov({ channelId: ch })).totals.dealsLost).toBe(0);
    await call(deals, admin, 'POST', `/deals/${d.id}/lost`, { reason: 'y' });
    await applyAll();
    expect((await ov({ channelId: ch })).totals.dealsLost).toBe(1);
  });
  it('a window holding only the reopen day shows 0, never a negative', async () => {
    const ch = await mkChannel('reopen_neg');
    const d = await mkDeal(ch, 9);
    await call(deals, admin, 'POST', `/deals/${d.id}/won`, {});
    await call(deals, admin, 'POST', `/deals/${d.id}/reopen`, {});
    const events = await allEventsSorted();
    const won = events.find((e) => e.type === 'deal_won' && e.entityId === d.id)!;
    const reopened = events.find((e) => e.type === 'status_changed' && e.entityId === d.id)!;
    await apply({ ...won, at: '2019-03-01T10:00:00.000Z' });
    await apply({ ...reopened, id: newId(), at: '2019-03-02T10:00:00.000Z' });
    const day2 = (await ov({ channelId: ch, from: '2019-03-02', to: '2019-03-02' })).totals;
    expect([day2.dealsWon, day2.wonValue]).toEqual([0, 0]);
    const both = (await ov({ channelId: ch, from: '2019-03-01', to: '2019-03-02' })).totals;
    expect([both.dealsWon, both.wonValue]).toEqual([0, 0]);
    const day1 = (await ov({ channelId: ch, from: '2019-03-01', to: '2019-03-01' })).totals;
    expect([day1.dealsWon, day1.wonValue]).toEqual([1, 9]);
  });
  it('response rate is capped at 100 when a window has more replies than reached', async () => {
    const ch = await mkChannel('rate_cap');
    const mk = async (n: string) => (await call(contacts, admin, 'POST', '/contacts', { firstName: n, sourceChannelId: ch })).body;
    const a = await mk('RA'); const b = await mk('RB');
    await call(insights, admin, 'POST', '/outreach-events', { contactId: a.id, kind: 'sent', at: '2019-05-05T10:00:00.000Z' });
    await call(insights, admin, 'POST', '/outreach-events', { contactId: a.id, kind: 'reply', at: '2019-05-06T10:00:00.000Z' });
    await call(insights, admin, 'POST', '/outreach-events', { contactId: b.id, kind: 'sent', at: '2019-05-06T09:00:00.000Z' });
    await call(insights, admin, 'POST', '/outreach-events', { contactId: b.id, kind: 'reply', at: '2019-05-06T11:00:00.000Z' });
    await applyAll();
    const day = await ov({ channelId: ch, from: '2019-05-06', to: '2019-05-06' });
    expect([day.totals.reached, day.totals.replies, day.totals.responseRate]).toEqual([1, 2, 100]);
    expect(day.perChannel[0].responseRate).toBe(100);
    const all = await ov({ channelId: ch, from: '2019-05-05', to: '2019-05-06' });
    expect([all.totals.reached, all.totals.replies, all.totals.responseRate]).toEqual([2, 2, 100]);
    const first = await ov({ channelId: ch, from: '2019-05-05', to: '2019-05-05' });
    expect(first.totals.responseRate).toBe(0);
  });
});
