import { z } from 'zod';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody } from '../../shared/http/router';
import { activityRepo, dealRepo, leadRepo, orgRepo, contactRepo } from '../../shared/db/repos';
import { doc, tables, tableForEntityKey } from '../../shared/db/client';
import { bump, diffChanges, eventItem, transact, type TxItem } from '../../shared/db/tx';
import { listChildIds, relPuts, syncRelations, type Parent } from '../../shared/db/relations';
import { newId, nowIso } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { resolveFilter } from '../../shared/http/with-saved-filter';
import { assertCanDelete } from '../../shared/http/permissions';
import { notFound } from '../../shared/http/errors';
import { CreateActivityInput, UpdateActivityInput, type Activity } from '../../shared/types/activity';
import { deleteFromCalendar, isCalendarActivity, pushToCalendar, updateInCalendar } from '../../shared/domain/calendar-sync';

const router = createRouter();
const FILTERS = { ownerId: 'ownerId', type: 'type', priority: 'priority' };

const parentsOf = (a: Pick<Activity, 'contactId' | 'organizationId' | 'leadId' | 'dealId'>): Parent[] => [
  ...(a.contactId ? [{ type: 'CONTACT' as const, id: a.contactId }] : []), ...(a.organizationId ? [{ type: 'ORG' as const, id: a.organizationId }] : []),
  ...(a.leadId ? [{ type: 'LEAD' as const, id: a.leadId }] : []), ...(a.dealId ? [{ type: 'DEAL' as const, id: a.dealId }] : []),
];
const pkOf = (p: Parent) => `${p.type}#${p.id}`;
const nextAt = (a: Activity) => `${a.dueDate}T${a.dueTime ?? '23:59'}:00.000Z`;

                                                                                                   
async function recompute(parents: Parent[]): Promise<void> {
  for (const p of parents) {
    const ids = await listChildIds(p, 'ACT#', { limit: 500 });
    const acts = await activityRepo.getMany(ids.items);
    const next = acts.filter((a) => !a.done).sort((a, b) => nextAt(a).localeCompare(nextAt(b)))[0];
    const last = acts.filter((a) => a.doneAt).map((a) => a.doneAt as string).sort().pop() ?? null;
    const names: Record<string, string> = { '#n': 'nextActivityAt', '#l': 'lastActivityAt' };
    const values: Record<string, unknown> = { ':n': next ? nextAt(next) : null, ':l': last };
    let expr = 'SET #n = :n, #l = :l';
    if (p.type === 'LEAD') { names['#i'] = 'nextActivityId'; values[':i'] = next?.id ?? null; expr += ', #i = :i'; }
    await doc.send(new UpdateCommand({ TableName: tableForEntityKey(pkOf(p)), Key: { PK: pkOf(p), SK: 'META' }, UpdateExpression: expr, ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeNames: names, ExpressionAttributeValues: values })).catch(() => undefined);
  }
}

router.get('/activities', withAuth('activities:read', NoBody, async (req) => {
  const filter = await resolveFilter<Activity>(req, FILTERS);
  const limit = pageLimit(req.query);
  const { from, to, done } = req.query;
  const inRange = (a: Activity) => (!from || a.dueDate >= from) && (!to || a.dueDate <= to) && (!filter || filter(a));
  const link: Parent | null = req.query.dealId ? { type: 'DEAL', id: req.query.dealId } : req.query.leadId ? { type: 'LEAD', id: req.query.leadId }
    : req.query.contactId ? { type: 'CONTACT', id: req.query.contactId } : req.query.organizationId ? { type: 'ORG', id: req.query.organizationId } : null;
  if (link) {
    const ids = await listChildIds(link, 'ACT#', { limit, cursor: req.query.cursor });
    const items = (await activityRepo.getMany(ids.items)).filter((a) => inRange(a) && (done === undefined || a.done === (done === 'true')))
      .sort((a, b) => (a.dueDate + (a.dueTime ?? '')).localeCompare(b.dueDate + (b.dueTime ?? '')));
    return { items, nextCursor: ids.nextCursor };
  }
  if (req.query.mine === 'true') return activityRepo.query({ index: 'GSI1', pk: `OWNER#${req.ctx.userId}#ACT`, limit, cursor: req.query.cursor, filter: (a) => inRange(a) && (done === undefined || a.done === (done === 'true')) });
  const partition = (flag: 0 | 1) => activityRepo.query({ index: 'GSI4', pk: `ACT#DONE#${flag}`, limit, cursor: req.query.cursor, filter: inRange, forward: flag === 0 });
  if (done === 'true') return partition(1);
  return partition(0);
}));

router.post('/activities', withAuth('activities:write', CreateActivityInput, async (req, body) => {
  const [contact, org, lead, deal] = await Promise.all([
    body.contactId ? contactRepo.get(body.contactId) : null, body.organizationId ? orgRepo.get(body.organizationId) : null,
    body.leadId ? leadRepo.get(body.leadId) : null, body.dealId ? dealRepo.get(body.dealId) : null,
  ]);
  if (body.contactId && !contact) throw notFound('contact');
  if (body.organizationId && !org) throw notFound('organization');
  if (body.leadId && !lead) throw notFound('lead');
  if (body.dealId && !deal) throw notFound('deal');
  const now = nowIso();
  const a: Activity = {
    id: newId(), type: body.type, subject: body.subject, done: false, doneAt: null, dueDate: body.dueDate, dueTime: body.dueTime ?? null,
    durationMinutes: body.durationMinutes ?? null, priority: body.priority ?? null, ownerId: body.ownerId ?? req.ctx.userId,
    dealId: body.dealId ?? null, leadId: body.leadId ?? null, contactId: body.contactId ?? deal?.contactId ?? lead?.contactId ?? null,
    organizationId: body.organizationId ?? deal?.organizationId ?? lead?.organizationId ?? null, participantIds: body.participantIds ?? [],
    attendeeEmails: body.attendeeEmails ?? [], location: body.location ?? null, videoLink: body.videoLink ?? null, note: body.note ?? null,
    calendarAccountId: body.calendarAccountId ?? null, externalEventId: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  };
  const parents = parentsOf(a);
  const channelId = deal?.sourceChannelId ?? lead?.sourceChannelId ?? contact?.sourceChannelId ?? null;
  const items: TxItem[] = [
    activityRepo.buildPut(a), ...relPuts(`ACT#${a.id}`, parents), ...parents.map((p) => bump(pkOf(p), { totalActivities: 1, undoneActivities: 1 })),
    eventItem({ entityType: 'activity', entityId: a.id, actorId: req.ctx.userId, type: 'created', channelId, ownerId: a.ownerId, pipelineId: deal?.pipelineId ?? null, meta: { type: a.type, subject: a.subject } }),
    ...(a.type === 'meeting' ? [eventItem({ entityType: 'activity', entityId: a.id, actorId: req.ctx.userId, type: 'meeting_booked', channelId, ownerId: a.ownerId, pipelineId: deal?.pipelineId ?? null, meta: { dealId: a.dealId, leadId: a.leadId, contactId: a.contactId } })] : []),
  ];
  await transact(items);
  let result = a;
  if (isCalendarActivity(a)) {
    try {
      const pushed = await pushToCalendar(a);
      if (pushed) result = await activityRepo.update(a.id, { externalEventId: pushed.externalEventId, videoLink: a.videoLink ?? pushed.videoLink });
    } catch (e) { console.error('calendar push failed', e); }
  }
  await recompute(parents);
  return result;
}, { status: 201 }));

router.get('/activities/{id}', withAuth('activities:read', NoBody, (req) => activityRepo.require(req.params.id!, 'activity')));

router.patch('/activities/{id}', withAuth('activities:write', UpdateActivityInput, async (req, body) => {
  const existing = await activityRepo.require(req.params.id!, 'activity');
  const { item, next } = activityRepo.buildUpdate(existing, body);
  const items: TxItem[] = [item];
  const before = parentsOf(existing); const after = parentsOf(next);
  const bKeys = new Set(before.map(pkOf)); const aKeys = new Set(after.map(pkOf));
  if (before.length !== after.length || [...bKeys].some((k) => !aKeys.has(k))) {
    items.push(...(await syncRelations(`ACT#${existing.id}`, after)));
    const own: Record<string, number> = existing.done ? { totalActivities: 1, doneActivities: 1 } : { totalActivities: 1, undoneActivities: 1 };
    const neg = Object.fromEntries(Object.entries(own).map(([k, v]) => [k, -v]));
    items.push(...before.filter((p) => !aKeys.has(pkOf(p))).map((p) => bump(pkOf(p), neg)), ...after.filter((p) => !bKeys.has(pkOf(p))).map((p) => bump(pkOf(p), own)));
  }
  const changes = diffChanges(existing, next, ['type', 'subject', 'dueDate', 'dueTime', 'durationMinutes', 'priority', 'ownerId', 'dealId', 'leadId', 'contactId', 'organizationId', 'location', 'note']);
  if (changes.length) items.push(eventItem({ entityType: 'activity', entityId: existing.id, actorId: req.ctx.userId, type: 'updated', ownerId: next.ownerId, changes }));
  await transact(items);
  if (next.externalEventId) await updateInCalendar(next).catch((e) => console.error('calendar update failed', e));
  await recompute([...before, ...after]);
  return next;
}));

const DoneInput = z.object({ done: z.boolean().default(true) });
router.post('/activities/{id}/done', withAuth('activities:write', DoneInput, async (req, body) => {
  const existing = await activityRepo.require(req.params.id!, 'activity');
  if (existing.done === body.done) return existing;
  const { item, next } = activityRepo.buildUpdate(existing, { done: body.done, doneAt: body.done ? nowIso() : null });
  const parents = parentsOf(existing);
  const d = body.done ? { undoneActivities: -1, doneActivities: 1 } : { undoneActivities: 1, doneActivities: -1 };
  await transact([item, ...parents.map((p) => bump(pkOf(p), d)),
    ...(body.done ? [eventItem({ entityType: 'activity', entityId: existing.id, actorId: req.ctx.userId, type: 'activity_done', ownerId: existing.ownerId, meta: { type: existing.type } })] : [])]);
  await recompute(parents);
  return next;
}));

router.delete('/activities/{id}', withAuth('activities:read', NoBody, async (req) => {
  const a = await activityRepo.require(req.params.id!, 'activity');
  assertCanDelete(req, 'activities', a.ownerId);
  const parents = parentsOf(a);
  const own: Record<string, number> = a.done ? { totalActivities: -1, doneActivities: -1 } : { totalActivities: -1, undoneActivities: -1 };
  await transact([activityRepo.buildSoftDelete(a), ...(await syncRelations(`ACT#${a.id}`, [])), ...parents.map((p) => bump(pkOf(p), own)),
    eventItem({ entityType: 'activity', entityId: a.id, actorId: req.ctx.userId, type: 'deleted', ownerId: a.ownerId })]);
  await deleteFromCalendar(a).catch((e) => console.error('calendar delete failed', e));
  await recompute(parents);
  return { ok: true };
}));

export const handler = router.handle;
