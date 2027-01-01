import { z } from 'zod';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { channelRepo, contactRepo, pipelineRepo } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { eventItem, transact, type TxItem } from '../../shared/db/tx';
import { nowIso, today } from '../../shared/db/util';
import { badRequest, notFound } from '../../shared/http/errors';
import { Id } from '../../shared/types/primitives';
import { METRICS, type StatMetric } from '../../shared/types/stats';
import { PIPELINE_SCOPED_METRICS } from '../../shared/domain/stats';

const router = createRouter();
type Series = Record<string, { count: number; valueSum: number }>;

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function* eachDay(from: string, to: string) { for (let d = from; d <= to; d = addDays(d, 1)) yield d; }
const MIN_DATE = '1970-01-01';
const MAX_DATE = '2100-12-31';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isValidCalendarDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00Z`);
  if (Number.isNaN(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === s;
}

async function series(metric: StatMetric, channelId: string, ownerId: string, pipelineId: string, from: string, to: string): Promise<Series> {
  const pk = PIPELINE_SCOPED_METRICS.has(metric) ? pipelineId : 'ALL';
  const res = await doc.send(new QueryCommand({
    TableName: tables.stats, KeyConditionExpression: 'PK = :p AND SK BETWEEN :a AND :b',
    ExpressionAttributeValues: { ':p': `${metric}#${channelId}#${ownerId}#${pk}`, ':a': from, ':b': to },
  }));
  return Object.fromEntries((res.Items ?? []).map((i) => [String(i.GSI6SK), { count: Number(i.count ?? 0), valueSum: Number(i.valueSum ?? 0) }]));
}
// A window that contains only the day a deal was reopened nets to a negative (the win it reverses was counted earlier); show 0, never a negative.
const total = (s: Series) => {
  const t = Object.values(s).reduce((a, d) => ({ count: a.count + d.count, valueSum: a.valueSum + d.valueSum }), { count: 0, valueSum: 0 });
  return { count: Math.max(0, t.count), valueSum: Math.max(0, t.valueSum) };
};
// Replies and reached are counted per period, so a short window can hold more replies than reached (a reply to an earlier outreach): cap at 100%.
const rate = (replies: number, reached: number) => (reached ? Math.min(100, Math.round((replies / reached) * 1000) / 10) : 0);

router.get('/insights/overview', withAuth('insights:read', NoBody, async (req) => {
  // An empty value (?to=) means "not given", exactly like leaving it out.
  const to = req.query.to || today();
  if (!isValidCalendarDate(to)) throw badRequest('from and to must be real calendar dates in YYYY-MM-DD form');
  const from = req.query.from || addDays(to, -29);
  if (!isValidCalendarDate(from)) throw badRequest('from and to must be real calendar dates in YYYY-MM-DD form');
  // Outside this window the date arithmetic leaves the 4-digit-year form (9999-12-31 + 1 day) and nothing real is recorded anyway.
  if (from < MIN_DATE || to > MAX_DATE) throw badRequest(`Dates must be between ${MIN_DATE} and ${MAX_DATE}`);
  if (from > to) throw badRequest('from and to must be YYYY-MM-DD with from <= to');
  if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) throw badRequest('The range is limited to one year');
  // Filters become part of a DynamoDB key: a malformed (or huge) id can never match anything, and a huge one would overflow the key (a 500).
  for (const k of ['channelId', 'ownerId', 'pipelineId'] as const) {
    if (req.query[k] && !Id.safeParse(req.query[k]).success) throw badRequest(`${k} is not a valid id`);
  }
  const channelId = req.query.channelId || 'ALL';
  const ownerId = req.query.ownerId || 'ALL';
  let pipelineId = 'ALL';
  if (req.query.pipelineId) {
    if (!(await pipelineRepo.get(req.query.pipelineId))) throw notFound('pipeline');
    pipelineId = req.query.pipelineId;
  }

  const read = (m: StatMetric, from_ = from, to_ = to) => series(m, channelId, ownerId, pipelineId, from_, to_);
  const main = Object.fromEntries(await Promise.all(METRICS.map(async (m) => [m, await read(m)] as const))) as Record<StatMetric, Series>;
  const totals = Object.fromEntries(METRICS.map((m) => [m, total(main[m])])) as Record<StatMetric, { count: number; valueSum: number }>;

  const t = today();
  const [m7, m30] = await Promise.all([read('meetings_booked', addDays(t, -6), t), read('meetings_booked', addDays(t, -29), t)]);

  const channels = (await channelRepo.all('CONFIG#CHANNEL')).filter((c) => c.isActive).sort((a, b) => a.order - b.order);
  const visibleChannels = channelId === 'ALL' ? channels : channels.filter((c) => c.id === channelId);
  const perChannel = await Promise.all(visibleChannels.map(async (c) => {
    const [reached, replies, leads, meetings, won] = await Promise.all(
      (['reached', 'replies', 'leads_created', 'meetings_booked', 'deals_won'] as const).map((m) => series(m, c.id, ownerId, pipelineId, from, to)),
    );
    const r = total(reached).count; const p = total(replies).count;
    return { channel: { id: c.id, name: c.name, color: c.color }, reached: r, replies: p, responseRate: rate(p, r), leads: total(leads).count, meetings: total(meetings).count, dealsWon: total(won).count };
  }));

  const daily = [...eachDay(from, to)].map((date) => ({ date, reached: main.reached[date]?.count ?? 0, replies: main.replies[date]?.count ?? 0 }));
  return {
    range: { from, to }, filters: { channelId, ownerId, pipelineId },
    totals: {
      reached: totals.reached.count, replies: totals.replies.count, responseRate: rate(totals.replies.count, totals.reached.count),
      leadsCreated: totals.leads_created.count, dealsCreated: totals.deals_created.count, dealsWon: totals.deals_won.count, dealsLost: totals.deals_lost.count,
      wonValue: totals.won_value.valueSum, meetingsBooked: totals.meetings_booked.count,
      meetingsLast7Days: total(m7).count, meetingsLast30Days: total(m30).count,
    },
    funnel: [
      { stage: 'Reached', count: totals.reached.count }, { stage: 'Replies', count: totals.replies.count }, { stage: 'Leads', count: totals.leads_created.count },
      { stage: 'Meetings', count: totals.meetings_booked.count }, { stage: 'Deals won', count: totals.deals_won.count },
    ],
    daily, perChannel,
  };
}));

const OutreachInput = z.object({ contactId: Id, kind: z.enum(['sent', 'reply']), statusId: Id.nullable().optional(), at: z.string().datetime().optional() });
const FUTURE_SKEW_MS = 5 * 60_000;   // clocks differ a little; outreach cannot happen in the future
   
                                                                                                                 
                                                                                                        
                                                              
   
router.post('/outreach-events', withAuth('contacts:update', OutreachInput, async (req, body) => {
  const contact = await contactRepo.require(body.contactId, 'contact');
  if (body.at && Date.parse(body.at) > Date.now() + FUTURE_SKEW_MS) throw badRequest('at cannot be in the future');
  const at = body.at ?? nowIso();
  const patch: Record<string, unknown> = {};
  const items: TxItem[] = [];
  const ev = (type: 'outreach_sent' | 'reply_received') => eventItem({ entityType: 'contact', entityId: contact.id, actorId: req.ctx.userId, type, at, channelId: contact.sourceChannelId, ownerId: contact.ownerId, meta: { via: req.event.headers['x-salesync-via'] ?? 'ui' } });
  if (!contact.firstReachedAt) { patch.firstReachedAt = at; items.push(ev('outreach_sent')); }
  if (body.kind === 'reply' && !contact.repliedAt) { patch.repliedAt = at; items.push(ev('reply_received')); }
  const recorded = items.length > 0;   // an outreach/reply event was written (a status change alone does not count)
  if (body.statusId !== undefined && body.statusId !== contact.statusId) patch.statusId = body.statusId;
  if (Object.keys(patch).length === 0) return { recorded: false, contact };
  const { item, next } = contactRepo.buildUpdate(contact, patch);
  if (patch.statusId !== undefined) items.push(eventItem({ entityType: 'contact', entityId: contact.id, actorId: req.ctx.userId, type: 'status_changed', channelId: contact.sourceChannelId, ownerId: contact.ownerId, changes: [{ field: 'statusId', from: contact.statusId, to: patch.statusId }] }));
  await transact([item, ...items]);
  return { recorded, contact: next };
}));

export const handler = router.handle;
