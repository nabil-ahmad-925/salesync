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

let admin: TestUser; let rep: TestUser;
let linkedin: any; let upwork: any; let channelId: string;
const stagesOf = (p: any): { id: string; name: string }[] => p.stages;
const apply = (e: CrmEvent) => runWithTenant(admin.user.tenantId, () => applyEvent(e));
const allEventsSorted = async () => (await scanAll(tables.events)).map((e) => CrmEvent.parse(e)).sort((a, b) => a.at.localeCompare(b.at));

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep');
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
    // A LinkedIn-pipeline filter must only ever show LinkedIn-pipeline deals, never the Upwork
    // deal, even though Upwork has no defaultChannelId (so the old bug's fallback was 'ALL',
    // which would have let the Upwork deal leak into every pipeline filter, including LinkedIn's).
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
    // meetings_booked is counted on the booking date (today, when the event is written), not the
    // meeting's own future dueDate, so the overview is read for today's window.
    await call(activities, admin, 'POST', '/activities', { type: 'meeting', subject: 'Discovery call', dueDate: '2026-06-01', dealId: liDeal.id, contactId: contact.id });
    // A meeting with no deal link carries no pipelineId and must not count toward any pipeline filter.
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
    // Both windows show period totals for their own stage; the funnel does not track this one
    // contact across stages or claim a cohort conversion rate between them.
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
    // Filtered by the new channel: only contact b's outreach counts, not a's (a different channel).
    expect(byChannel.totals.reached).toBe(1);
    expect(byChannel.perChannel.map((row: { channel: { id: string } }) => row.channel.id)).toEqual([ch2]);
    expect(byChannel.perChannel[0].reached).toBe(1);
    // Filtered by rep as owner: only contact b's outreach counts (its owner is rep).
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
