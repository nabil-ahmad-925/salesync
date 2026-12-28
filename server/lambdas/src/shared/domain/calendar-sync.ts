import { PutCommand, GetCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { activityRepo, calendarAccountRepo, userRepo } from '../db/repos';
import { calendarProviderFor } from '../integrations';
import type { CalendarEventInput } from '../integrations/types';
import type { Activity } from '../types/activity';

const CALENDAR_TYPES = new Set(['meeting', 'call', 'lunch']);
export const isCalendarActivity = (a: Pick<Activity, 'type' | 'calendarAccountId'>) => CALENDAR_TYPES.has(a.type) && !!a.calendarAccountId;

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
  return {
    calendarId: account.calendarId ?? 'primary',
    input: { subject: a.subject, ...localRange(a), timezone: owner?.timezone ?? 'UTC', attendees: a.attendeeEmails, location: a.location, description: a.note },
  };
}

export const extKey = (accountId: string, externalId: string) => ({ PK: `EXT#${accountId}#${externalId}`, SK: 'META' });
export async function activityIdForExternal(accountId: string, externalId: string): Promise<string | null> {
  const res = await doc.send(new GetCommand({ TableName: tables.calendarAccounts, Key: extKey(accountId, externalId) }));
  return (res.Item?.activityId as string | undefined) ?? null;
}

// Durable create-attempt record. Keyed by activity+account (not just activity id) so switching accounts,
// which legitimately creates a new event, gets a new operationId rather than colliding with the old attempt.
// `operationId` is derived deterministically, so every retry of the same logical create recomputes the same
// value with no extra state to persist.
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
  // Claim this create attempt first so two concurrent/duplicated retries for the same Activity+account
  // cannot both reach the provider create below. The loser simply returns null: the caller either already
  // has (or will shortly get, from the winner) a persisted externalEventId.
  if (!(await claimCreateAttempt(a.id, accountId, operationId))) return null;
  try {
    const { input, calendarId } = await eventInput(a);
    const provider = await calendarProviderFor(await calendarAccountRepo.require(accountId));
    // createEventIdempotent uses operationId as a durable, retry-stable marker: if the provider create
    // succeeded on an earlier attempt but we crashed before persisting externalEventId below, this call
    // recovers the already-created event instead of creating a second one, where the provider supports it
    // (Google: yes, via a client-supplied event id; Microsoft: best-effort only, see its adapter).
    const { externalId, videoLink, recoverable } = await provider.createEventIdempotent(calendarId, input, operationId);
    if (!recoverable) {
      console.warn('provider has no supported create-idempotency mechanism; a crash between this create and the next line could still duplicate the event', a.id, accountId);
    }
    // Persist externalEventId onto the Activity immediately so the externalEventId guard above blocks a
    // later retry even if this write's own result is lost to the caller.
    await activityRepo.update(a.id, { externalEventId: externalId, videoLink: a.videoLink ?? videoLink, calendarEventRemoved: false }).catch((e) => {
      console.error('failed to persist externalEventId after provider create; caller will retry this write', a.id, externalId, e);
    });
    // A lookup-index failure must not drop the externalEventId we already return/persist above: the event
    // and the Activity's externalEventId both exist either way. Record pending lookup-index work on the
    // Activity itself (reusing the existing calendarSyncPending retry flow) so background sync can repair
    // just this index write later, without ever touching the provider again.
    await doc.send(new PutCommand({ TableName: tables.calendarAccounts, Item: { ...extKey(accountId, externalId), activityId: a.id, entityType: 'ExternalLink', schemaVersion: 1 } })).catch(async (e) => {
      console.error('failed to write external-event lookup index; scheduling a background retry of just this index write', a.id, externalId, e);
      await activityRepo.update(a.id, { calendarSyncPending: true, calendarSyncAction: 'repair_lookup', pendingLookupExternalEventId: externalId, calendarSyncError: String((e as Error).message).slice(0, 300) }).catch(() => undefined);
    });
    return { externalEventId: externalId, videoLink };
  } finally {
    await clearCreateAttempt(a.id, accountId);
  }
}

// Repairs a lookup-index write that failed after the provider event and Activity.externalEventId both
// already existed. Never creates or updates a provider event: it only retries the EXT# PutCommand.
export async function repairPendingLookup(a: Activity): Promise<void> {
  if (!a.calendarAccountId || !a.pendingLookupExternalEventId) return;
  await doc.send(new PutCommand({ TableName: tables.calendarAccounts, Item: { ...extKey(a.calendarAccountId, a.pendingLookupExternalEventId), activityId: a.id, entityType: 'ExternalLink', schemaVersion: 1 } }));
  await activityRepo.update(a.id, { calendarSyncPending: false, calendarSyncAction: null, calendarSyncError: null, pendingLookupExternalEventId: null });
}
export async function updateInCalendar(a: Activity): Promise<void> {
  if (!a.calendarAccountId || !a.externalEventId) return;
  const { input, calendarId } = await eventInput(a);
  await (await calendarProviderFor(await calendarAccountRepo.require(a.calendarAccountId))).updateEvent(calendarId, a.externalEventId, input);
}
export async function deleteFromCalendar(a: Activity): Promise<void> {
  if (!a.calendarAccountId || !a.externalEventId) return;
  const account = await calendarAccountRepo.require(a.calendarAccountId);
  await (await calendarProviderFor(account)).deleteEvent(account.calendarId ?? 'primary', a.externalEventId);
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
