import { z } from 'zod';
import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { activityRepo, calendarAccountRepo, userRepo, dealRepo, leadRepo, orgRepo, contactRepo } from '../../shared/db/repos';
import { bump, diffChanges, eventItem, transact, type TxItem } from '../../shared/db/tx';
import { listChildIds, relPuts, syncRelations, type Parent } from '../../shared/db/relations';
import { newId, nowIso } from '../../shared/db/util';
import { pageLimit } from '../../shared/http/list';
import { resolveFilter } from '../../shared/http/with-saved-filter';
import { assertCanDelete, assertCanModify, getRolePermissions } from '../../shared/http/permissions';
import { badRequest, forbidden, notFound } from '../../shared/http/errors';
import { CreateActivityInput, UpdateActivityInput, type Activity } from '../../shared/types/activity';
import { Id, isRealCalendarDate } from '../../shared/types/primitives';
import { assertActiveOwner } from '../../shared/domain/leads';
import { parentsOf, pkOf, recompute, removeActivity } from '../../shared/domain/activities';
import { defaultCalendarAccountId, isCalendarActivity, pushToCalendar, pushUpdate, runAccountSwitch } from '../../shared/domain/calendar-sync';

const router = createRouter();
const FILTERS = { ownerId: 'ownerId', type: 'type', priority: 'priority' };

// Record ids are 26 characters (or a 36-character user id). Anything else cannot exist, so answer 404 without touching the database
// (a huge id would otherwise overflow a DynamoDB key and become a 500).
const idParam = (req: { params: Record<string, string | undefined> }): string => {
  const id = req.params.id!;
  if (!Id.safeParse(id).success) throw notFound('activity');
  return id;
};
const uniq = <T,>(items: T[] | undefined): T[] | undefined => (items ? [...new Set(items)] : items);

function primaryEmailOf(contact: { emails: { value: string; primary: boolean }[] } | null): string | null {
  if (!contact) return null;
  return contact.emails.find((e) => e.primary)?.value ?? contact.emails[0]?.value ?? null;
}

/** Everyone linked to the activity is invited: its contact, or else the contact of its deal or lead, and its participants. */
async function linkedEmails(a: Pick<Activity, 'contactId' | 'participantIds'>): Promise<string[]> {
  const people = await contactRepo.getMany([...(a.contactId ? [a.contactId] : []), ...a.participantIds]);
  return people.map(primaryEmailOf).filter((e): e is string => !!e);
}

/** A calendar someone picks must be theirs, the activity owner's, or shared with the company. */
async function assertCalendarUsable(req: Req, accountId: string, ownerId: string): Promise<void> {
  if (!req.can('calendar:own')) throw forbidden('Your role has no calendar');
  const account = await calendarAccountRepo.get(accountId);
  if (!account || !(account.isShared || account.ownerId === req.ctx.userId || account.ownerId === ownerId)) throw notFound('calendar account');
}
/** The owner's calendar, if their role has one. */
async function calendarOf(req: Req, ownerId: string): Promise<string | null> {
  const owner = ownerId === req.ctx.userId ? null : await userRepo.get(ownerId);
  const has = owner ? (await getRolePermissions(owner.roleId)).has('calendar:own') : req.can('calendar:own');
  return has ? defaultCalendarAccountId(ownerId) : null;
}

async function validateReferences(input: Partial<Pick<Activity, 'contactId' | 'organizationId' | 'leadId' | 'dealId' | 'participantIds'>>): Promise<void> {
  const [contact, organization, lead, deal, participants] = await Promise.all([
    input.contactId ? contactRepo.get(input.contactId) : Promise.resolve(null),
    input.organizationId ? orgRepo.get(input.organizationId) : Promise.resolve(null),
    input.leadId ? leadRepo.get(input.leadId) : Promise.resolve(null),
    input.dealId ? dealRepo.get(input.dealId) : Promise.resolve(null),
    input.participantIds ? contactRepo.getMany([...new Set(input.participantIds)]) : Promise.resolve([]),
  ]);
  if (input.contactId && !contact) throw notFound('contact');
  if (input.organizationId && !organization) throw notFound('organization');
  if (input.leadId && !lead) throw notFound('lead');
  if (input.dealId && !deal) throw notFound('deal');
  if (input.participantIds && participants.length !== new Set(input.participantIds).size) throw notFound('participant contact');
}

router.get('/activities', withAuth('activities:read', NoBody, async (req) => {
  const filter = await resolveFilter<Activity>(req, FILTERS);
  const limit = pageLimit(req.query);
  const { from, to, done } = req.query;
  if (done !== undefined && !['true', 'false', 'all'].includes(done)) throw badRequest('done must be true, false, or all');
  if (from !== undefined && !isRealCalendarDate(from)) throw badRequest('from must be a real date like 2031-01-31');
  if (to !== undefined && !isRealCalendarDate(to)) throw badRequest('to must be a real date like 2031-01-31');
  for (const key of ['dealId', 'leadId', 'contactId', 'organizationId'] as const) {
    if (req.query[key] !== undefined && !Id.safeParse(req.query[key]).success) throw badRequest(`${key} is not a valid id`);
  }
  const matchesDone = (activity: Activity) => done === undefined || done === 'all' || activity.done === (done === 'true');
  const inRange = (a: Activity) => (!from || a.dueDate >= from) && (!to || a.dueDate <= to) && (!filter || filter(a));
  const link: Parent | null = req.query.dealId ? { type: 'DEAL', id: req.query.dealId } : req.query.leadId ? { type: 'LEAD', id: req.query.leadId }
    : req.query.contactId ? { type: 'CONTACT', id: req.query.contactId } : req.query.organizationId ? { type: 'ORG', id: req.query.organizationId } : null;
  if (link) {
    const ids = await listChildIds(link, 'ACT#', { limit, cursor: req.query.cursor });
    const items = (await activityRepo.getMany(ids.items)).filter((a) => inRange(a) && matchesDone(a))
      .sort((a, b) => (a.dueDate + (a.dueTime ?? '')).localeCompare(b.dueDate + (b.dueTime ?? '')));
    return { items, nextCursor: ids.nextCursor };
  }
  if (req.query.mine === 'true') return activityRepo.query({ index: 'GSI1', pk: `OWNER#${req.ctx.userId}#ACT`, limit, cursor: req.query.cursor, filter: (a) => inRange(a) && matchesDone(a) });
  if (done === undefined || done === 'all') return allActivityStatuses(limit, req.query.cursor, inRange);
  const partition = (flag: 0 | 1) => activityRepo.query({ index: 'GSI4', pk: `ACT#DONE#${flag}`, limit, cursor: req.query.cursor, filter: inRange, forward: flag === 0 });
  if (done === 'true') return partition(1);
  return partition(0);
}));

async function allActivityStatuses(limit: number, cursor: string | undefined, filter: (activity: Activity) => boolean) {
  const decoded = cursor ? (() => {
    let parsed: unknown;
    try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw badRequest('Invalid cursor'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw badRequest('Invalid cursor');
    const keys = Object.keys(parsed);
    // Our own cursors always carry a "todo" and/or "done" position and nothing else.
    if (keys.length === 0 || keys.some((k) => k !== 'todo' && k !== 'done')) throw badRequest('Invalid cursor');
    return parsed as Record<string, unknown>;
  })() : {};
  const todoCursor = typeof decoded.todo === 'string' ? decoded.todo : undefined;
  const doneCursor = typeof decoded.done === 'string' ? decoded.done : undefined;
  const queryStatus = (flag: 0 | 1, next: string | undefined, pageLimit = limit) => activityRepo.query({ index: 'GSI4', pk: `ACT#DONE#${flag}`, limit: pageLimit, cursor: next, filter, forward: true });
  const [todo, completed] = await Promise.all([queryStatus(0, todoCursor), queryStatus(1, doneCursor)]);
  const ordered = [...todo.items.map((activity) => ({ activity, flag: 0 as const })), ...completed.items.map((activity) => ({ activity, flag: 1 as const }))]
    .sort((a, b) => `${a.activity.dueDate}#${a.activity.dueTime ?? '00:00'}#${a.activity.id}`.localeCompare(`${b.activity.dueDate}#${b.activity.dueTime ?? '00:00'}#${b.activity.id}`));
  const selected = ordered.slice(0, limit);
  const countTodo = selected.filter((item) => item.flag === 0).length;
  const countCompleted = selected.length - countTodo;
  const nextFor = async (flag: 0 | 1, page: { items: Activity[]; nextCursor?: string }, previous: string | undefined, consumed: number) => {
    if (consumed === 0) return page.items.length === 0 ? page.nextCursor : previous;
    if (consumed >= page.items.length) return page.nextCursor;
    return (await queryStatus(flag, previous, consumed)).nextCursor;
  };
  const [nextTodo, nextCompleted] = await Promise.all([
    nextFor(0, todo, todoCursor, countTodo), nextFor(1, completed, doneCursor, countCompleted),
  ]);
  const nextCursor = nextTodo || nextCompleted
    ? Buffer.from(JSON.stringify({ ...(nextTodo ? { todo: nextTodo } : {}), ...(nextCompleted ? { done: nextCompleted } : {}) })).toString('base64url')
    : undefined;
  return { items: selected.map((item) => item.activity), nextCursor };
}

router.post('/activities', withAuth('activities:create', CreateActivityInput, async (req, body) => {
  if (body.participantIds) body.participantIds = uniq(body.participantIds)!;
  await assertActiveOwner(body.ownerId, req.ctx.tenantId);
  await validateReferences(body);
  const [contact, org, lead, deal] = await Promise.all([
    body.contactId ? contactRepo.get(body.contactId) : null, body.organizationId ? orgRepo.get(body.organizationId) : null,
    body.leadId ? leadRepo.get(body.leadId) : null, body.dealId ? dealRepo.get(body.dealId) : null,
  ]);
  if (body.contactId && !contact) throw notFound('contact');
  if (body.organizationId && !org) throw notFound('organization');
  if (body.leadId && !lead) throw notFound('lead');
  if (body.dealId && !deal) throw notFound('deal');
  // Left out means the owner's own calendar; null means Salesync only.
  const ownerId = body.ownerId ?? req.ctx.userId;
  if (body.calendarAccountId) await assertCalendarUsable(req, body.calendarAccountId, ownerId);
  const calendarAccountId = body.calendarAccountId !== undefined ? body.calendarAccountId : await calendarOf(req, ownerId);
  const now = nowIso();
  const contactId = body.contactId ?? deal?.contactId ?? lead?.contactId ?? null;
  const attendeeEmails = [...new Set([...(body.attendeeEmails ?? []), ...(await linkedEmails({ contactId, participantIds: body.participantIds ?? [] }))])];
  const a: Activity = {
    id: newId(), type: body.type, subject: body.subject, done: false, doneAt: null, dueDate: body.dueDate, dueTime: body.dueTime ?? null,
    durationMinutes: body.durationMinutes ?? null, priority: body.priority ?? null, ownerId,
    dealId: body.dealId ?? null, leadId: body.leadId ?? null, contactId,
    organizationId: body.organizationId ?? deal?.organizationId ?? lead?.organizationId ?? null, participantIds: body.participantIds ?? [],
    attendeeEmails, location: body.location ?? null, videoLink: body.videoLink ?? null, note: body.note ?? null,
    calendarAccountId, externalEventId: null, calendarSyncPending: false, calendarSyncError: null,
    calendarSyncAction: null, pendingOldCalendarAccountId: null, pendingOldExternalEventId: null, calendarEventRemoved: false,
    pendingLookupExternalEventId: null, calendarTimezone: null,
    createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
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
      if (pushed) result = await activityRepo.update(a.id, { externalEventId: pushed.externalEventId, videoLink: a.videoLink ?? pushed.videoLink, calendarSyncPending: false, calendarSyncError: null });
    } catch (e) {
      console.error('calendar push failed', e);
      result = await activityRepo.update(a.id, { calendarSyncPending: true, calendarSyncError: String((e as Error).message).slice(0, 300) }).catch(() => a);
    }
  }
  await recompute(parents);
  return result;
}, { status: 201 }));

router.get('/activities/{id}', withAuth('activities:read', NoBody, (req) => activityRepo.require(idParam(req), 'activity')));

router.patch('/activities/{id}', withAuth('activities:update', UpdateActivityInput, async (req, body) => {
  const id = idParam(req);
  if (body.participantIds) body.participantIds = uniq(body.participantIds)!;
  if (body.attendeeEmails) body.attendeeEmails = uniq(body.attendeeEmails)!;
  await assertActiveOwner(body.ownerId, req.ctx.tenantId);
  await validateReferences(body);
  const existing = await activityRepo.require(id, 'activity');
  assertCanModify(req, 'activities', existing.ownerId);
  if (body.calendarAccountId && body.calendarAccountId !== existing.calendarAccountId) await assertCalendarUsable(req, body.calendarAccountId, body.ownerId ?? existing.ownerId);
  const patch = { ...body };
  // Only people newly linked by this edit are added, so a guest who was taken off stays off.
  const viaDeal = body.dealId && body.dealId !== existing.dealId ? (await dealRepo.get(body.dealId))?.contactId : null;
  const viaLead = body.leadId && body.leadId !== existing.leadId ? (await leadRepo.get(body.leadId))?.contactId : null;
  const known = new Set([existing.contactId, ...existing.participantIds]);
  const added = [body.contactId, viaDeal, viaLead, ...(body.participantIds ?? [])].filter((c): c is string => !!c && !known.has(c));
  const addedEmails = added.length ? await linkedEmails({ contactId: null, participantIds: added }) : [];
  if (addedEmails.length) patch.attendeeEmails = [...new Set([...(body.attendeeEmails ?? existing.attendeeEmails), ...addedEmails])];
  const { item, next } = activityRepo.buildUpdate(existing, patch);
  const items: TxItem[] = [item];
  const before = parentsOf(existing); const after = parentsOf(next);
  const bKeys = new Set(before.map(pkOf)); const aKeys = new Set(after.map(pkOf));
  if (before.length !== after.length || [...bKeys].some((k) => !aKeys.has(k))) {
    items.push(...(await syncRelations(`ACT#${existing.id}`, after)));
    const own: Record<string, number> = existing.done ? { totalActivities: 1, doneActivities: 1 } : { totalActivities: 1, undoneActivities: 1 };
    const neg = Object.fromEntries(Object.entries(own).map(([k, v]) => [k, -v]));
    items.push(...before.filter((p) => !aKeys.has(pkOf(p))).map((p) => bump(pkOf(p), neg)), ...after.filter((p) => !bKeys.has(pkOf(p))).map((p) => bump(pkOf(p), own)));
  }
  const changes = diffChanges(existing, next, ['type', 'subject', 'dueDate', 'dueTime', 'durationMinutes', 'priority', 'ownerId', 'dealId', 'leadId', 'contactId', 'participantIds', 'organizationId', 'attendeeEmails', 'location', 'videoLink', 'note']);
  if (changes.length) items.push(eventItem({ entityType: 'activity', entityId: existing.id, actorId: req.ctx.userId, type: 'updated', ownerId: next.ownerId, changes }));
  await transact(items);
  let result = next;
  const calendarMoved = body.calendarAccountId !== undefined && body.calendarAccountId !== existing.calendarAccountId;
  if (calendarMoved) {
    const cleared = existing.externalEventId ? await activityRepo.update(next.id, { externalEventId: null }) : next;
    await runAccountSwitch(cleared, existing.calendarAccountId, existing.externalEventId);
    result = await activityRepo.require(next.id, 'activity');
  } else if (next.externalEventId) {
    result = await pushUpdate(next).catch((e) => { console.error('calendar update failed', e); return next; });
  }
  await recompute([...before, ...after]);
  return result;
}));

const DoneInput = z.object({ done: z.boolean().default(true) });
router.post('/activities/{id}/done', withAuth('activities:update', DoneInput, async (req, body) => {
  const existing = await activityRepo.require(idParam(req), 'activity');
  assertCanModify(req, 'activities', existing.ownerId);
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
  const a = await activityRepo.require(idParam(req), 'activity');
  assertCanDelete(req, 'activities', a.ownerId);
  await removeActivity(a, req.ctx.userId);
  return { ok: true };
}));

export const handler = router.handle;
