import { PutCommand, GetCommand, DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { activityRepo, calendarAccountRepo, userRepo } from '../db/repos';
import { calendarProviderFor } from '../integrations';
import type { CalendarEventInput } from '../integrations/types';
import type { Activity } from '../types/activity';
import type { CalendarAccount } from '../types/accounts';

// Every activity goes to the calendar it is set to. Only these types have guests: a task or deadline never invites anyone.
const INVITE_TYPES = new Set(['meeting', 'call', 'lunch']);
export const isCalendarActivity = (a: Pick<Activity, 'calendarAccountId'>) => !!a.calendarAccountId;

/** The calendar a person's new activities go to when none was chosen: one they connected themselves. */
export async function defaultCalendarAccountId(ownerId: string): Promise<string | null> {
  const own = (await calendarAccountRepo.all('TYPE#CALENDAR_ACCOUNT', { index: 'GSI2' })).filter((a) => a.ownerId === ownerId && a.status !== 'disconnected');
  return (own.find((a) => a.status === 'connected') ?? own[0])?.id ?? null;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
                                                                                                                        
export function localRange(a: Pick<Activity, 'dueDate' | 'dueTime' | 'durationMinutes'>) {
  const [y, m, d] = a.dueDate.split('-').map(Number) as [number, number, number];
  const [hh, mm] = (a.dueTime ?? '09:00').split(':').map(Number) as [number, number];
  const start = Date.UTC(y, m - 1, d, hh, mm);
  const end = start + (a.durationMinutes ?? 30) * 60_000;
  const fmt = (t: number) => { const x = new Date(t); return `${x.getUTCFullYear()}-${pad2(x.getUTCMonth() + 1)}-${pad2(x.getUTCDate())}T${pad2(x.getUTCHours())}:${pad2(x.getUTCMinutes())}:00`; };
  return { startIso: fmt(start), endIso: fmt(end) };
}
                                                                    
export function toLocalParts(iso: string, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

async function eventInput(a: Activity): Promise<{ input: CalendarEventInput; calendarId: string }> {
  const account = await calendarAccountRepo.require(a.calendarAccountId!, 'calendar account');
  const owner = await userRepo.get(a.ownerId);
  const invites = INVITE_TYPES.has(a.type);
  return {
    calendarId: account.calendarId ?? 'primary',
    // The note is never sent: guests would see it.
    input: { subject: a.subject, ...localRange(a), timezone: owner?.timezone ?? 'UTC', attendees: invites ? a.attendeeEmails : [], location: a.location, conference: invites },
  };
}

export const extKey = (accountId: string, externalId: string) => ({ PK: `EXT#${accountId}#${externalId}`, SK: 'META' });
export async function activityIdForExternal(accountId: string, externalId: string): Promise<string | null> {
  const res = await doc.send(new GetCommand({ TableName: tables.calendarAccounts, Key: extKey(accountId, externalId) }));
  return (res.Item?.activityId as string | undefined) ?? null;
}

const createAttemptKey = (activityId: string, accountId: string) => ({ PK: `ACTCREATE#${activityId}#${accountId}`, SK: 'META' });
export const operationIdFor = (activityId: string, accountId: string) => `${activityId}-${accountId}`;

async function claimCreateAttempt(activityId: string, accountId: string, operationId: string): Promise<boolean> {
  try {
    await doc.send(new PutCommand({
      TableName: tables.calendarAccounts,
      Item: { ...createAttemptKey(activityId, accountId), activityId, accountId, operationId, entityType: 'CalendarCreateAttempt', schemaVersion: 1, createdAt: new Date().toISOString() },
      ConditionExpression: 'attribute_not_exists(pk)',
    }));
    return true;
  } catch (e) {
    if ((e as { name?: string }).name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}
async function clearCreateAttempt(activityId: string, accountId: string): Promise<void> {
  await doc.send(new DeleteCommand({ TableName: tables.calendarAccounts, Key: createAttemptKey(activityId, accountId) })).catch(() => undefined);
}

export async function pushToCalendar(a: Activity): Promise<{ externalEventId: string; videoLink: string | null } | null> {
  if (!isCalendarActivity(a) || a.externalEventId) return null;
  const accountId = a.calendarAccountId!;
  const operationId = operationIdFor(a.id, accountId);
  if (!(await claimCreateAttempt(a.id, accountId, operationId))) return null;
  try {
    const { input, calendarId } = await eventInput(a);
    const provider = await calendarProviderFor(await calendarAccountRepo.require(accountId));
    const { externalId, videoLink, recoverable } = await provider.createEventIdempotent(calendarId, input, operationId);
    if (!recoverable) {
      console.warn('provider has no supported create-idempotency mechanism; a crash between this create and the next line could still duplicate the event', a.id, accountId);
    }
    await activityRepo.update(a.id, { externalEventId: externalId, videoLink: a.videoLink ?? videoLink, calendarEventRemoved: false, calendarTimezone: input.timezone }).catch((e) => {
      console.error('failed to persist externalEventId after provider create; caller will retry this write', a.id, externalId, e);
    });
    await doc.send(new PutCommand({ TableName: tables.calendarAccounts, Item: { ...extKey(accountId, externalId), activityId: a.id, entityType: 'ExternalLink', schemaVersion: 1 } })).catch(async (e) => {
      console.error('failed to write external-event lookup index; scheduling a background retry of just this index write', a.id, externalId, e);
      await activityRepo.update(a.id, { calendarSyncPending: true, calendarSyncAction: 'repair_lookup', pendingLookupExternalEventId: externalId, calendarSyncError: String((e as Error).message).slice(0, 300) }).catch(() => undefined);
    });
    return { externalEventId: externalId, videoLink };
  } finally {
    await clearCreateAttempt(a.id, accountId);
  }
}

export async function repairPendingLookup(a: Activity): Promise<void> {
  if (!a.calendarAccountId || !a.pendingLookupExternalEventId) return;
  await doc.send(new PutCommand({ TableName: tables.calendarAccounts, Item: { ...extKey(a.calendarAccountId, a.pendingLookupExternalEventId), activityId: a.id, entityType: 'ExternalLink', schemaVersion: 1 } }));
  await activityRepo.update(a.id, { calendarSyncPending: false, calendarSyncAction: null, calendarSyncError: null, pendingLookupExternalEventId: null });
}
async function updateInCalendar(a: Activity): Promise<Activity> {
  const { input, calendarId } = await eventInput(a);
  await (await calendarProviderFor(await calendarAccountRepo.require(a.calendarAccountId!))).updateEvent(calendarId, a.externalEventId!, input);
  return a.calendarTimezone === input.timezone ? a : activityRepo.update(a.id, { calendarTimezone: input.timezone });
}
const updateKey = (accountId: string, activityId: string) => ({ PK: `CALUPD#${accountId}`, SK: activityId });

/** Queues an activity's event to be sent again by the background sync. Until then, the calendar's older version is not copied back. */
export async function queueCalendarUpdate(a: Activity, error: string | null): Promise<Activity> {
  await doc.send(new PutCommand({ TableName: tables.calendarAccounts, Item: { ...updateKey(a.calendarAccountId!, a.id), activityId: a.id, entityType: 'CalendarUpdate', schemaVersion: 1 } }));
  return activityRepo.update(a.id, { calendarSyncPending: true, calendarSyncAction: 'update_event', calendarSyncError: error });
}

/** Sends an edited activity to its calendar. An edit the provider refuses is queued instead of lost. */
export async function pushUpdate(a: Activity): Promise<Activity> {
  if (!a.calendarAccountId || !a.externalEventId) return a;
  let sent: Activity;
  try {
    sent = await updateInCalendar(a);
  } catch (e) {
    console.error('calendar update failed; queued for retry', a.id, e);
    return queueCalendarUpdate(a, String((e as Error).message).slice(0, 300));
  }
  if (sent.calendarSyncAction !== 'update_event') return sent;
  // The queued update may have taken the place of an earlier unfinished step. Finish that one too.
  if (sent.pendingLookupExternalEventId) await repairPendingLookup(sent);
  if (sent.pendingOldExternalEventId) { await runAccountSwitch(sent, sent.pendingOldCalendarAccountId, sent.pendingOldExternalEventId); return activityRepo.require(sent.id); }
  return activityRepo.update(sent.id, { calendarSyncPending: false, calendarSyncAction: null, calendarSyncError: null, pendingLookupExternalEventId: null });
}

export async function retryCalendarUpdates(accountId: string): Promise<void> {
  for (const item of await queued(`CALUPD#${accountId}`)) {
    const id = item.activityId as string;
    try {
      const a = await activityRepo.get(id);
      // Deleted or moved to another calendar since: there is nothing left to send here.
      const current = a && a.calendarAccountId === accountId && a.externalEventId && a.calendarSyncAction === 'update_event';
      if (current && (await pushUpdate(a)).calendarSyncAction === 'update_event') continue;
      await doc.send(new DeleteCommand({ TableName: tables.calendarAccounts, Key: updateKey(accountId, id) }));
    } catch (e) {
      console.error('calendar update retry failed', accountId, id, e);
    }
  }
}

/** After a person changes time zone, their upcoming events are sent again so 10:00 stays 10:00. */
export async function resendForTimezone(account: CalendarAccount, timezone: string): Promise<void> {
  if (account.ownerTimezone === null || account.ownerTimezone === timezone) return;
  const today = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const stale: Activity[] = [];
  let cursor: string | undefined;
  do {
    const page = await activityRepo.query({ index: 'GSI1', pk: `OWNER#${account.ownerId}#ACT`, skBetween: [today, '9999'], limit: 100, cursor,
      filter: (a) => a.calendarAccountId === account.id && !!a.externalEventId && a.calendarTimezone !== timezone && a.calendarSyncAction === null });
    stale.push(...page.items); cursor = page.nextCursor;
  } while (cursor);
  for (const a of stale) await queueCalendarUpdate(a, null);
}

async function queued(pk: string): Promise<Record<string, unknown>[]> {
  const res = await doc.send(new QueryCommand({ TableName: tables.calendarAccounts, KeyConditionExpression: '#p = :p', ExpressionAttributeNames: { '#p': 'PK' }, ExpressionAttributeValues: { ':p': pk }, Limit: 50 }));
  return res.Items ?? [];
}
const removalKey = (accountId: string, externalId: string) => ({ PK: `CALDEL#${accountId}`, SK: externalId });

/** Removes a deleted activity's events. One the provider refuses is queued, and the background sync tries it again. */
export async function deleteFromCalendar(a: Activity): Promise<void> {
  const events: [string | null, string | null][] = [
    [a.calendarAccountId, a.externalEventId], [a.calendarAccountId, a.pendingLookupExternalEventId], [a.pendingOldCalendarAccountId, a.pendingOldExternalEventId],
  ];
  const done = new Set<string>();
  for (const [accountId, externalId] of events) {
    if (!accountId || !externalId || done.has(`${accountId} ${externalId}`)) continue;
    done.add(`${accountId} ${externalId}`);
    try {
      await deleteOldEvent(accountId, externalId);
    } catch (e) {
      console.error('calendar delete failed; queued for retry', a.id, accountId, externalId, e);
      await doc.send(new PutCommand({ TableName: tables.calendarAccounts, Item: { ...removalKey(accountId, externalId), externalId, entityType: 'CalendarRemoval', schemaVersion: 1 } }));
    }
  }
}

export async function retryCalendarRemovals(accountId: string): Promise<void> {
  for (const item of await queued(`CALDEL#${accountId}`)) {
    const externalId = item.externalId as string;
    try {
      await deleteOldEvent(accountId, externalId);
      await doc.send(new DeleteCommand({ TableName: tables.calendarAccounts, Key: removalKey(accountId, externalId) }));
    } catch (e) {
      console.error('calendar delete retry failed', accountId, externalId, e);
    }
  }
}

async function deleteOldEvent(oldAccountId: string, oldExternalId: string): Promise<void> {
  const account = await calendarAccountRepo.require(oldAccountId);
  await (await calendarProviderFor(account)).deleteEvent(account.calendarId ?? 'primary', oldExternalId);
}

export async function runAccountSwitch(activity: Activity, oldAccountId: string | null, oldExternalId: string | null): Promise<void> {
  let current = activity;
  const pendingOldAccountId = oldAccountId ?? current.pendingOldCalendarAccountId;
  const pendingOldExternalId = oldExternalId ?? current.pendingOldExternalEventId;
  let deleteFailed = false;
  if (pendingOldAccountId && pendingOldExternalId) {
    if (current.pendingOldCalendarAccountId !== pendingOldAccountId || current.pendingOldExternalEventId !== pendingOldExternalId) {
      current = await activityRepo.update(current.id, { pendingOldCalendarAccountId: pendingOldAccountId, pendingOldExternalEventId: pendingOldExternalId });
    }
    try {
      await deleteOldEvent(pendingOldAccountId, pendingOldExternalId);
      current = await activityRepo.update(current.id, { pendingOldCalendarAccountId: null, pendingOldExternalEventId: null });
    } catch (e) {
      console.error('calendar delete failed on account move', e);
      deleteFailed = true;
      current = await activityRepo.update(current.id, { calendarSyncPending: true, calendarSyncAction: 'delete_old', calendarSyncError: String((e as Error).message).slice(0, 300) });
    }
  }
  let createFailed = false;
  if (!current.externalEventId && current.calendarAccountId && isCalendarActivity(current)) {
    try {
      const pushed = await pushToCalendar({ ...current, externalEventId: null });
      if (pushed) current = await activityRepo.update(current.id, { externalEventId: pushed.externalEventId, videoLink: current.videoLink ?? pushed.videoLink, calendarEventRemoved: false });
    } catch (e) {
      console.error('calendar push failed on account move', e);
      createFailed = true;
      current = await activityRepo.update(current.id, { calendarSyncPending: true, calendarSyncAction: 'create_new', calendarSyncError: String((e as Error).message).slice(0, 300) });
    }
  }
  if (!deleteFailed && !createFailed) {
    await activityRepo.update(current.id, { calendarSyncPending: false, calendarSyncAction: null, calendarSyncError: null });
  }
}
