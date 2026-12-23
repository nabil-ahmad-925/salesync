import { PutCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { calendarAccountRepo, userRepo } from '../db/repos';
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

                                                                                                                         
export async function pushToCalendar(a: Activity): Promise<{ externalEventId: string; videoLink: string | null } | null> {
  if (!isCalendarActivity(a)) return null;
  const { input, calendarId } = await eventInput(a);
  const provider = await calendarProviderFor(await calendarAccountRepo.require(a.calendarAccountId!));
  const { externalId, videoLink } = await provider.createEvent(calendarId, input);
  await doc.send(new PutCommand({ TableName: tables.calendarAccounts, Item: { ...extKey(a.calendarAccountId!, externalId), activityId: a.id, entityType: 'ExternalLink', schemaVersion: 1 } }));
  return { externalEventId: externalId, videoLink };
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
