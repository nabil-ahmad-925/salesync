import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock({ oauthClient: async () => ({ clientId: 'test-client', clientSecret: 'test-secret' }) }));

import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as calendar } from '../src/handlers/calendar';
import { handler as activities } from '../src/handlers/activities';
import { handler as contacts } from '../src/handlers/contacts';
import { calendarAccountRepo, userRepo } from '../src/shared/db/repos';
import { newId, nowIso } from '../src/shared/db/util';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { GoogleCalendarProvider } from '../src/shared/integrations/google';
import { GraphCalendarProvider } from '../src/shared/integrations/microsoft';
import { localRange, toLocalParts } from '../src/shared/domain/calendar-sync';
import type { CalendarEventInput } from '../src/shared/integrations/types';

let admin: TestUser;
let rep: TestUser;

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

const eventInput: CalendarEventInput = {
  subject: 'Planning call',
  startIso: '2035-03-12T09:30:00',
  endIso: '2035-03-12T10:00:00',
  timezone: 'Asia/Karachi',
  attendees: ['guest@example.com'],
  location: 'Online',
  description: 'Discuss the plan',
};

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin');
  rep = await makeUser('rep');
});

afterEach(() => vi.unstubAllGlobals());
afterAll(dropTables);

describe('calendar time helpers', () => {
  it('uses default meeting time and duration, and converts provider timestamps to the owner timezone', () => {
    expect(localRange({ dueDate: '2035-03-12', dueTime: null, durationMinutes: null })).toEqual({
      startIso: '2035-03-12T09:00:00',
      endIso: '2035-03-12T09:30:00',
    });
    expect(localRange({ dueDate: '2035-03-12', dueTime: '23:30', durationMinutes: 60 })).toEqual({
      startIso: '2035-03-12T23:30:00',
      endIso: '2035-03-13T00:30:00',
    });
    expect(toLocalParts('2035-03-12T09:30:00Z', 'Asia/Karachi')).toEqual({ date: '2035-03-12', time: '14:30' });
  });
});

describe('calendar provider adapters', () => {
  it('reads Google calendar changes across pages and separates cancelled events', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({
        items: [
          { id: 'event-1', summary: 'First event', start: { dateTime: '2035-03-12T09:00:00Z' }, end: { dateTime: '2035-03-12T09:30:00Z' } },
          { id: 'event-deleted', status: 'cancelled' },
        ],
        nextPageToken: 'page-2',
      }))
      .mockResolvedValueOnce(jsonResponse({
        items: [{ id: 'event-2', start: { date: '2035-03-13' }, end: { date: '2035-03-14' } }],
        nextSyncToken: 'sync-2',
      }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new GoogleCalendarProvider(`google-refresh-${newId()}`).listChanges('primary', null);

    expect(result.events).toEqual([
      { externalId: 'event-1', subject: 'First event', startIso: '2035-03-12T09:00:00Z', endIso: '2035-03-12T09:30:00Z', location: null, videoLink: null },
      { externalId: 'event-2', subject: '(no title)', startIso: '2035-03-13T00:00:00Z', endIso: '2035-03-14T00:00:00Z', location: null, videoLink: null },
    ]);
    expect(result.deletedIds).toEqual(['event-deleted']);
    expect(result.nextSyncToken).toBe('sync-2');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('pageToken=page-2');
  });

  it('creates, updates, and deletes Google events with the expected payload and invite behavior', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({ id: 'created-event', hangoutLink: 'https://meet.test/abc' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GoogleCalendarProvider(`google-write-${newId()}`);

    expect(await provider.createEvent('team/calendar', eventInput)).toEqual({ externalId: 'created-event', videoLink: 'https://meet.test/abc' });
    await provider.updateEvent('team/calendar', 'created-event', eventInput);
    await provider.deleteEvent('team/calendar', 'created-event');

    const createCall = fetchMock.mock.calls[1];
    expect(String(createCall?.[0])).toContain('/calendars/team%2Fcalendar/events?sendUpdates=all');
    expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({
      summary: 'Planning call',
      start: { dateTime: eventInput.startIso, timeZone: 'Asia/Karachi' },
      attendees: [{ email: 'guest@example.com' }],
    });
    expect(String(fetchMock.mock.calls[2]?.[1]?.method)).toBe('PATCH');
    expect(String(fetchMock.mock.calls[3]?.[1]?.method)).toBe('DELETE');
  });

  it('requests a Google Meet conference on create and prefers its video entry point over hangoutLink', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({
        id: 'created-event', hangoutLink: 'https://meet.test/legacy',
        conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }] },
      }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GoogleCalendarProvider(`google-meet-${newId()}`);

    const result = await provider.createEvent('primary', eventInput);

    expect(result).toEqual({ externalId: 'created-event', videoLink: 'https://meet.google.com/abc-defg-hij' });
    const createCall = fetchMock.mock.calls[1];
    expect(String(createCall?.[0])).toContain('conferenceDataVersion=1');
    const sentBody = JSON.parse(String(createCall?.[1]?.body));
    expect(sentBody.conferenceData.createRequest.conferenceSolutionKey).toEqual({ type: 'hangoutsMeet' });
    expect(typeof sentBody.conferenceData.createRequest.requestId).toBe('string');
    expect(sentBody.conferenceData.createRequest.requestId.length).toBeGreaterThan(0);
  });

  it('does not request a new Meet conference on update, so the existing link is preserved', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GoogleCalendarProvider(`google-meet-update-${newId()}`);

    await provider.updateEvent('primary', 'created-event', eventInput);

    const updateCall = fetchMock.mock.calls[1];
    expect(String(updateCall?.[0])).not.toContain('conferenceDataVersion');
    expect(JSON.parse(String(updateCall?.[1]?.body))).not.toHaveProperty('conferenceData');
  });

  it('reads Microsoft delta events and deleted IDs', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'graph-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({
        value: [
          { id: 'graph-event', subject: 'Graph event', start: { dateTime: '2035-03-12T09:30:00', timeZone: 'UTC' }, end: { dateTime: '2035-03-12T10:00:00', timeZone: 'UTC' } },
          { id: 'graph-deleted', '@removed': { reason: 'deleted' } },
        ],
        '@odata.deltaLink': 'https://graph.microsoft.com/delta?token=next',
      }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new GraphCalendarProvider(`graph-refresh-${newId()}`).listChanges('ignored', null);

    expect(result.events).toEqual([{
      externalId: 'graph-event', subject: 'Graph event', startIso: '2035-03-12T09:30:00Z',
      endIso: '2035-03-12T10:00:00Z', location: null, videoLink: null,
    }]);
    expect(result.deletedIds).toEqual(['graph-deleted']);
    expect(result.nextSyncToken).toBe('https://graph.microsoft.com/delta?token=next');
  });

  it('converts Microsoft event times to UTC using the event timeZone instead of assuming UTC', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'graph-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({
        value: [
          { id: 'graph-local-event', subject: 'Local event', start: { dateTime: '2035-03-12T09:30:00', timeZone: 'Asia/Karachi' }, end: { dateTime: '2035-03-12T10:00:00', timeZone: 'Asia/Karachi' } },
        ],
        '@odata.deltaLink': 'https://graph.microsoft.com/delta?token=next',
      }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new GraphCalendarProvider(`graph-refresh-${newId()}`).listChanges('ignored', null);

    expect(result.events).toEqual([{
      externalId: 'graph-local-event', subject: 'Local event', startIso: '2035-03-12T04:30:00.000Z',
      endIso: '2035-03-12T05:00:00.000Z', location: null, videoLink: null,
    }]);
  });

  it('converts around a DST spring-forward transition using the correct offset on each side', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'graph-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({
        value: [
          { id: 'before-dst', subject: 'Before transition', start: { dateTime: '2035-03-11T01:30:00', timeZone: 'America/New_York' }, end: { dateTime: '2035-03-11T01:45:00', timeZone: 'America/New_York' } },
          { id: 'after-dst', subject: 'After transition', start: { dateTime: '2035-03-11T03:30:00', timeZone: 'America/New_York' }, end: { dateTime: '2035-03-11T03:45:00', timeZone: 'America/New_York' } },
        ],
        '@odata.deltaLink': 'https://graph.microsoft.com/delta?token=dst',
      }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new GraphCalendarProvider(`graph-dst-${newId()}`).listChanges('ignored', null);

    const before = result.events.find((e) => e.externalId === 'before-dst')!;
    const after = result.events.find((e) => e.externalId === 'after-dst')!;
    expect(before.startIso).toBe('2035-03-11T06:30:00.000Z');
    expect(after.startIso).toBe('2035-03-11T07:30:00.000Z');
  });

  it('converts a Windows timezone identifier the same as its IANA equivalent', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'graph-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({
        value: [
          { id: 'windows-tz-event', subject: 'Windows tz', start: { dateTime: '2035-03-12T09:30:00', timeZone: 'Pakistan Standard Time' }, end: { dateTime: '2035-03-12T10:00:00', timeZone: 'Pakistan Standard Time' } },
        ],
        '@odata.deltaLink': 'https://graph.microsoft.com/delta?token=win-tz',
      }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new GraphCalendarProvider(`graph-wintz-${newId()}`).listChanges('ignored', null);

    expect(result.events[0]!.startIso).toBe('2035-03-12T04:30:00.000Z');
  });

  it('surfaces provider failures instead of treating them as successful calendar changes', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(new Response('calendar unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(new GoogleCalendarProvider(`google-error-${newId()}`).listChanges('primary', 'sync-1'))
      .rejects.toThrow('Provider error 503: calendar unavailable');
  });
});

describe('calendar and scheduling-link routes', () => {
  it('returns only visible calendar accounts and never returns stored credentials', async () => {
    const account = (owner: TestUser, isShared: boolean) => runWithTenant(owner.user.tenantId, () => calendarAccountRepo.create({
      id: newId(), ownerId: owner.user.id, provider: 'google', address: `${newId()}@example.com`, isShared,
      credentialsEnc: 'encrypted:secret-token', status: 'connected', statusMessage: null, calendarId: 'primary',
      syncToken: null, lastSyncAt: null, ownerTimezone: null, createdAt: nowIso(), updatedAt: nowIso(), createdBy: owner.user.id, deletedAt: null,
    }));
    await account(rep, false);
    const shared = await account(rep, true);

    const result = await call(calendar, admin, 'GET', '/integrations/accounts');
    expect(result.status).toBe(200);
    expect(result.body.calendarAccounts).toHaveLength(1);
    expect(result.body.calendarAccounts[0]).toMatchObject({ id: shared.id, address: shared.address });
    expect(result.body.calendarAccounts[0]).not.toHaveProperty('credentialsEnc');
  });

  it('creates scheduling links, rejects duplicate slugs, and enforces owner-only edits', async () => {
    const body = {
      slug: `intro-${newId().slice(-8).toLowerCase()}`,
      title: 'Intro call',
      durationOptions: [30, 45],
      weeklyHours: {
        mon: [{ start: '09:00', end: '17:00' }], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [],
      },
      timezone: 'Asia/Karachi',
    };
    const created = await call(calendar, admin, 'POST', '/scheduling-links', body);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ bufferMinutes: 0, minNoticeHours: 4, maxDaysAhead: 30, isActive: true });
    expect((await call(calendar, admin, 'POST', '/scheduling-links', body)).status).toBe(400);
    expect((await call(calendar, rep, 'PATCH', `/scheduling-links/${created.body.id}`, { title: 'Changed by another owner' })).status).toBe(403);

    const updated = await call(calendar, admin, 'PATCH', `/scheduling-links/${created.body.id}`, { title: 'Updated title' });
    expect(updated.status).toBe(200);
    expect(updated.body.title).toBe('Updated title');
    expect((await call(calendar, admin, 'DELETE', `/scheduling-links/${created.body.id}`)).status).toBe(200);
    expect((await call(calendar, admin, 'GET', '/scheduling-links')).body.items.map((link: { id: string }) => link.id)).not.toContain(created.body.id);
  });
});

const connectGoogleAccount = (owner: TestUser) => runWithTenant(owner.user.tenantId, () => calendarAccountRepo.create({
  id: newId(), ownerId: owner.user.id, provider: 'google', address: `${newId()}@example.com`, isShared: false,
  credentialsEnc: `encrypted:${JSON.stringify({ provider: 'google', refreshToken: `google-refresh-${newId()}` })}`, status: 'connected', statusMessage: null, calendarId: 'primary',
  syncToken: null, lastSyncAt: null, ownerTimezone: null, createdAt: nowIso(), updatedAt: nowIso(), createdBy: owner.user.id, deletedAt: null,
}));

describe('scheduling-link slots', () => {
  const freeBusyResponse = (busy: { start: string; end: string }[]) => jsonResponse({ calendars: { primary: { busy } } });
  const link = (overrides: Partial<Record<string, unknown>> = {}) => ({
    slug: `slots-${newId().slice(-8).toLowerCase()}`,
    title: 'Intro call',
    durationOptions: [30],
    weeklyHours: { mon: [{ start: '09:00', end: '17:00' }], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
    timezone: 'Asia/Karachi',
    minNoticeHours: 0,
    maxDaysAhead: 3650,
    ...overrides,
  });

  it('returns free slots, excluding provider-busy periods and the required duration/buffer gaps', async () => {
    await connectGoogleAccount(admin);
    const created = await call(calendar, admin, 'POST', '/scheduling-links', link());
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(freeBusyResponse([{ start: '2035-06-18T04:30:00Z', end: '2035-06-18T05:00:00Z' }]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await call(calendar, admin, 'GET', `/scheduling-links/${created.body.id}/slots`, undefined, { date: '2035-06-18' });

    expect(result.status).toBe(200);
    expect(result.body.duration).toBe(30);
    expect(result.body.slots).toContain('09:00');
    expect(result.body.slots).not.toContain('09:30');
  });

  it('hides slots that overlap an existing Salesync Activity for the link owner, even with no provider conflict', async () => {
    await connectGoogleAccount(admin);
    const created = await call(calendar, admin, 'POST', '/scheduling-links', link());

    await call(activities, admin, 'POST', '/activities', {
      type: 'call', subject: 'Existing booked call', dueDate: '2035-06-18', dueTime: '10:00', durationMinutes: 30,
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(freeBusyResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await call(calendar, admin, 'GET', `/scheduling-links/${created.body.id}/slots`, undefined, { date: '2035-06-18' });

    expect(result.status).toBe(200);
    expect(result.body.slots).not.toContain('15:00');
    expect(result.body.slots).toContain('09:00');
  });

  it('converts an Activity dueDate/dueTime from the owner\'s timezone to UTC before blocking a slot, instead of treating local time as UTC', async () => {
    const owner = await makeUser('admin');
    await runWithTenant(owner.user.tenantId, () => userRepo.update(owner.user.id, { timezone: 'Asia/Karachi' }));
    await connectGoogleAccount(owner);
    const created = await call(calendar, owner, 'POST', '/scheduling-links', link({ timezone: 'UTC' }));

    await call(activities, owner, 'POST', '/activities', {
      type: 'call', subject: 'Owner-local booked call', dueDate: '2035-06-18', dueTime: '14:00', durationMinutes: 30,
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(freeBusyResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await call(calendar, owner, 'GET', `/scheduling-links/${created.body.id}/slots`, undefined, { date: '2035-06-18' });

    expect(result.status).toBe(200);
    expect(result.body.slots).not.toContain('09:00');
    expect(result.body.slots).toContain('14:00');
  });

  it('blocks a slot from an Activity booked in the owner\'s timezone across a DST transition, matching slot-generation DST handling', async () => {
    const owner = await makeUser('admin');
    await runWithTenant(owner.user.tenantId, () => userRepo.update(owner.user.id, { timezone: 'America/New_York' }));
    await connectGoogleAccount(owner);
    const created = await call(calendar, owner, 'POST', '/scheduling-links', link({
      weeklyHours: { sun: [{ start: '01:00', end: '04:00' }], mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] },
      timezone: 'America/New_York',
    }));

    await call(activities, owner, 'POST', '/activities', {
      type: 'call', subject: 'Booked after the DST jump', dueDate: '2035-03-11', dueTime: '03:00', durationMinutes: 30,
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(freeBusyResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await call(calendar, owner, 'GET', `/scheduling-links/${created.body.id}/slots`, undefined, { date: '2035-03-11' });

    expect(result.status).toBe(200);
    expect(result.body.slots).toContain('01:00');
    expect(result.body.slots).not.toContain('03:00');
    expect(result.body.slots).toContain('03:30');
  });

  it('generates slots with the correct UTC offset on each side of a DST spring-forward transition', async () => {
    await connectGoogleAccount(admin);
    const created = await call(calendar, admin, 'POST', '/scheduling-links', link({
      weeklyHours: { sun: [{ start: '01:00', end: '04:00' }], mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] },
      timezone: 'America/New_York',
    }));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(freeBusyResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await call(calendar, admin, 'GET', `/scheduling-links/${created.body.id}/slots`, undefined, { date: '2035-03-11' });

    expect(result.status).toBe(200);
    expect(result.body.slots).toContain('01:00');
    expect(result.body.slots).toContain('03:00');
  });

  it('rejects a date that is not a real calendar date, even when it matches the YYYY-MM-DD shape', async () => {
    await connectGoogleAccount(admin);
    const created = await call(calendar, admin, 'POST', '/scheduling-links', link());

    const result = await call(calendar, admin, 'GET', `/scheduling-links/${created.body.id}/slots`, undefined, { date: '2035-02-30' });

    expect(result.status).toBe(400);
  });

  it('excludes a slot whose start falls inside the minimum notice window, even if its end does not', async () => {
    await connectGoogleAccount(admin);
    const created = await call(calendar, admin, 'POST', '/scheduling-links', link({ minNoticeHours: 1000000 }));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(freeBusyResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await call(calendar, admin, 'GET', `/scheduling-links/${created.body.id}/slots`, undefined, { date: '2035-06-18' });

    expect(result.status).toBe(200);
    expect(result.body.slots).toEqual([]);
  });
});

describe('calendar account switch and sync retry', () => {
  it('rejects client-supplied calendarSyncPending and calendarSyncError on create, since they are server-owned', async () => {
    const created = await call(activities, admin, 'POST', '/activities', {
      calendarAccountId: null, type: 'task', subject: 'Client cannot set pending', dueDate: '2033-01-01',
      calendarSyncPending: true, calendarSyncError: 'fabricated',
    } as never);

    expect(created.status).toBe(201);
    expect(created.body.calendarSyncPending).toBe(false);
    expect(created.body.calendarSyncError).toBeNull();
  });

  it('keeps the old event id recoverable when the old-calendar delete fails during an account switch, and clears it once a retry succeeds', async () => {
    const accountA = await connectGoogleAccount(admin);
    const accountB = await connectGoogleAccount(admin);
    let deleteAttempts = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (url.includes('/calendar/v3/freeBusy') || url.includes('/events?') === false && init?.method === 'GET') return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
      if (init?.method === 'DELETE') { deleteAttempts++; return deleteAttempts === 1 ? new Response('calendar unavailable', { status: 500 }) : new Response(null, { status: 204 }); }
      if (init?.method === 'POST') return jsonResponse({ id: deleteAttempts === 0 ? 'old-event-id' : 'new-event-id', hangoutLink: null });
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Switch me', dueDate: '2033-01-02', calendarAccountId: accountA.id,
    })).body;
    expect(activity.externalEventId).toBe('old-event-id');

    const switched = await call(activities, admin, 'PATCH', `/activities/${activity.id}`, { calendarAccountId: accountB.id });

    expect(switched.status).toBe(200);
    const afterSwitch = (await call(activities, admin, 'GET', `/activities/${activity.id}`)).body;
    expect(afterSwitch.externalEventId).toBe('new-event-id');
    expect(afterSwitch.calendarSyncPending).toBe(true);
    expect(afterSwitch.calendarSyncAction).toBe('delete_old');
    expect(afterSwitch.pendingOldCalendarAccountId).toBe(accountA.id);
    expect(afterSwitch.pendingOldExternalEventId).toBe('old-event-id');
    expect(afterSwitch.calendarSyncError).toBeTruthy();
    expect(deleteAttempts).toBe(1);

    const { handler: backgroundSync } = await import('../src/handlers/background/calendar-sync');
    await runWithTenant(admin.user.tenantId, () => backgroundSync());

    const afterRetry = (await call(activities, admin, 'GET', `/activities/${activity.id}`)).body;
    expect(deleteAttempts).toBe(2);
    expect(afterRetry.calendarSyncPending).toBe(false);
    expect(afterRetry.calendarSyncAction).toBeNull();
    expect(afterRetry.pendingOldCalendarAccountId).toBeNull();
    expect(afterRetry.pendingOldExternalEventId).toBeNull();
    expect(afterRetry.externalEventId).toBe('new-event-id');
  });

  it('records the retry error message when a background calendar push retry fails again', async () => {
    const account = await connectGoogleAccount(admin);
    let createAttempts = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'POST') { createAttempts++; return new Response(createAttempts === 1 ? 'calendar unavailable' : 'still unavailable', { status: 503 }); }
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Push fails first', dueDate: '2033-01-03', calendarAccountId: account.id,
    })).body;
    expect(activity.calendarSyncPending).toBe(true);
    expect(activity.calendarSyncError).toContain('503');

    const { handler: backgroundSync } = await import('../src/handlers/background/calendar-sync');
    await runWithTenant(admin.user.tenantId, () => backgroundSync());

    const afterRetry = (await call(activities, admin, 'GET', `/activities/${activity.id}`)).body;
    expect(createAttempts).toBe(2);
    expect(afterRetry.calendarSyncPending).toBe(true);
    expect(afterRetry.calendarSyncError).toContain('still unavailable');
  });

  it('persists externalEventId onto the Activity before the lookup-index write, so a failure there cannot cause a duplicate create', async () => {
    const account = await connectGoogleAccount(admin);
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'POST') return jsonResponse({ id: 'created-before-index-write', hangoutLink: null });
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      calendarAccountId: null, type: 'call', subject: 'Index write fails after create', dueDate: '2033-01-04',
    })).body;

    const { activityRepo } = await import('../src/shared/db/repos');
    const updateSpy = vi.spyOn(activityRepo, 'update');

    const { pushToCalendar } = await import('../src/shared/domain/calendar-sync');
    const result = await runWithTenant(admin.user.tenantId, async () => {
      const withAccount = await activityRepo.update(activity.id, { calendarAccountId: account.id });
      return pushToCalendar(withAccount);
    });

    expect(result?.externalEventId).toBe('created-before-index-write');
    const updateCalls = updateSpy.mock.calls.filter(([id]) => id === activity.id);
    expect(updateCalls.some(([, patch]) => (patch as Record<string, unknown>).externalEventId === 'created-before-index-write')).toBe(true);
    const stored = await call(activities, admin, 'GET', `/activities/${activity.id}`);
    expect(stored.body.externalEventId).toBe('created-before-index-write');

    updateSpy.mockRestore();
  });

  it('refuses to re-create a provider event on retry once externalEventId is persisted, even after a DynamoDB failure right after the provider create', async () => {
    const account = await connectGoogleAccount(admin);
    let createAttempts = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'POST') { createAttempts++; return jsonResponse({ id: `created-${createAttempts}`, hangoutLink: null }); }
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      calendarAccountId: null, type: 'call', subject: 'Persist fails once, then retry', dueDate: '2033-01-05',
    })).body;

    const { activityRepo } = await import('../src/shared/db/repos');
    const { pushToCalendar } = await import('../src/shared/domain/calendar-sync');

    await runWithTenant(admin.user.tenantId, async () => {
      const withAccount = await activityRepo.update(activity.id, { calendarAccountId: account.id });
      const updateSpy = vi.spyOn(activityRepo, 'update').mockImplementationOnce(() => Promise.reject(new Error('DynamoDB throttled')));
      const firstResult = await pushToCalendar(withAccount);
      updateSpy.mockRestore();
      expect(firstResult?.externalEventId).toBe('created-1');
    });

    const afterFirstPush = await runWithTenant(admin.user.tenantId, () => activityRepo.update(activity.id, { externalEventId: 'created-1' }));
    expect(afterFirstPush.externalEventId).toBe('created-1');

    const retryResult = await runWithTenant(admin.user.tenantId, () => pushToCalendar(afterFirstPush));
    expect(retryResult).toBeNull();
    expect(createAttempts).toBe(1);
  });

  it('recovers the already-created Google event by its idempotent client-supplied id, instead of creating a second one, when externalEventId was never persisted at all', async () => {
    const account = await connectGoogleAccount(admin);
    let createAttempts = 0;
    let recoveredByGet = false;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'POST' && url.includes('/events?')) {
        createAttempts++;
        if (createAttempts === 1) return jsonResponse({ id: JSON.parse(String(init.body)).id, hangoutLink: null });
        return new Response('already exists', { status: 409 });
      }
      if ((!init || !init.method || init.method === 'GET') && /\/events\/[a-v0-9]+$/.test(url)) {
        recoveredByGet = true;
        return jsonResponse({ id: url.split('/').pop(), hangoutLink: null });
      }
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      calendarAccountId: null, type: 'call', subject: 'Never persisted, recovered by idempotent id', dueDate: '2033-01-06',
    })).body;

    const { activityRepo } = await import('../src/shared/db/repos');
    const { pushToCalendar } = await import('../src/shared/domain/calendar-sync');

    const firstResult = await runWithTenant(admin.user.tenantId, async () => {
      const withAccount = await activityRepo.update(activity.id, { calendarAccountId: account.id });
      const updateSpy = vi.spyOn(activityRepo, 'update').mockImplementationOnce(() => Promise.reject(new Error('process crashed')));
      const result = await pushToCalendar(withAccount);
      updateSpy.mockRestore();
      return result;
    });
    expect(firstResult).not.toBeNull();
    const firstExternalId = firstResult!.externalEventId;

    const stillUnpersisted = await runWithTenant(admin.user.tenantId, () => activityRepo.require(activity.id));
    expect(stillUnpersisted.externalEventId).toBeNull();

    const retryResult = await runWithTenant(admin.user.tenantId, () => pushToCalendar(stillUnpersisted));

    expect(createAttempts).toBe(2);
    expect(recoveredByGet).toBe(true);
    expect(retryResult?.externalEventId).toBe(firstExternalId);
    const stored = await call(activities, admin, 'GET', `/activities/${activity.id}`);
    expect(stored.body.externalEventId).toBe(firstExternalId);
  });

  it('rejects concurrent/duplicated retry invocations for the same Activity and account, so only one reaches the provider create', async () => {
    const account = await connectGoogleAccount(admin);
    let createAttempts = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'POST') { createAttempts++; return jsonResponse({ id: `concurrent-${createAttempts}`, hangoutLink: null }); }
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'call', subject: 'Concurrent retries', dueDate: '2033-01-07', calendarAccountId: account.id,
    })).body;
    expect(activity.externalEventId).toBeTruthy();
    const attemptsFromCreate = createAttempts;

    const { activityRepo } = await import('../src/shared/db/repos');
    const { pushToCalendar } = await import('../src/shared/domain/calendar-sync');
    const withoutExternalId = { ...(await runWithTenant(admin.user.tenantId, () => activityRepo.require(activity.id))), externalEventId: null };

    const [a, b] = await runWithTenant(admin.user.tenantId, () => Promise.all([pushToCalendar(withoutExternalId), pushToCalendar(withoutExternalId)]));

    expect(createAttempts).toBe(attemptsFromCreate + 1);
    expect([a, b].filter((r) => r !== null)).toHaveLength(1);
  });

  it('repairs a failed external-event lookup-index write in background retry, without any further provider create', async () => {
    const account = await connectGoogleAccount(admin);
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'POST') return jsonResponse({ id: 'lookup-repair-event', hangoutLink: null });
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      calendarAccountId: null, type: 'call', subject: 'Lookup index write fails', dueDate: '2033-01-08',
    })).body;

    const { activityRepo } = await import('../src/shared/db/repos');
    const { pushToCalendar, extKey } = await import('../src/shared/domain/calendar-sync');
    const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
    const realSend = DynamoDBDocumentClient.prototype.send;
    const extMarker = extKey(account.id, 'lookup-repair-event').PK;
    const putSpy = vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockImplementation(function (this: unknown, command: { input?: { Item?: Record<string, unknown> } }, ...rest: unknown[]) {
      const item = command.input?.Item;
      if (item && typeof item.sk === 'string' && item.sk.includes(extMarker)) return Promise.reject(new Error('index write throttled'));
      return (realSend as unknown as (...a: unknown[]) => Promise<unknown>).call(this, command, ...rest);
    } as typeof realSend);

    let result;
    try {
      result = await runWithTenant(admin.user.tenantId, async () => {
        const withAccount = await activityRepo.update(activity.id, { calendarAccountId: account.id });
        return pushToCalendar(withAccount);
      });
    } finally {
      putSpy.mockRestore();
    }
    expect(result?.externalEventId).toBe('lookup-repair-event');

    const afterFailedIndex = await runWithTenant(admin.user.tenantId, () => activityRepo.update(activity.id, { externalEventId: 'lookup-repair-event', calendarAccountId: account.id }));
    expect(afterFailedIndex.calendarSyncPending).toBe(true);
    expect(afterFailedIndex.calendarSyncAction).toBe('repair_lookup');
    expect(afterFailedIndex.pendingLookupExternalEventId).toBe('lookup-repair-event');

    const { activityIdForExternal } = await import('../src/shared/domain/calendar-sync');
    expect(await runWithTenant(admin.user.tenantId, () => activityIdForExternal(account.id, 'lookup-repair-event'))).toBeNull();

    const { handler: backgroundSync } = await import('../src/handlers/background/calendar-sync');
    await runWithTenant(admin.user.tenantId, () => backgroundSync());

    const afterRepair = (await call(activities, admin, 'GET', `/activities/${activity.id}`)).body;
    expect(afterRepair.calendarSyncPending).toBe(false);
    expect(afterRepair.calendarSyncAction).toBeNull();
    expect(afterRepair.pendingLookupExternalEventId).toBeNull();
    expect(afterRepair.externalEventId).toBe('lookup-repair-event');
    expect(await runWithTenant(admin.user.tenantId, () => activityIdForExternal(account.id, 'lookup-repair-event'))).toBe(activity.id);

    await runWithTenant(admin.user.tenantId, () => backgroundSync());
    const afterSecondRun = (await call(activities, admin, 'GET', `/activities/${activity.id}`)).body;
    expect(afterSecondRun.externalEventId).toBe('lookup-repair-event');
  });

  it('falls back to a best-effort marker search for Microsoft, which has no supported create-idempotency key, and reports recoverable: false', async () => {
    const { GraphCalendarProvider } = await import('../src/shared/integrations/microsoft');
    let createCalls = 0;
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('login.microsoftonline.com')) return jsonResponse({ access_token: 'graph-token', expires_in: 3600 });
      if (url.includes('/me/events?$filter=')) return jsonResponse({ value: [] });
      if (url.includes('/me/events') && init?.method === 'POST') { createCalls++; return jsonResponse({ id: 'graph-created-event', onlineMeeting: null }); }
      return jsonResponse({ value: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GraphCalendarProvider(`graph-idempotent-${newId()}`);

    const result = await provider.createEventIdempotent('ignored', eventInput, 'stable-operation-id');

    expect(result).toEqual({ externalId: 'graph-created-event', videoLink: null, recoverable: false });
    expect(createCalls).toBe(1);
    const createCall = fetchMock.mock.calls.find((c) => String(c[1]?.method) === 'POST' && String(c[0]).includes('/me/events'));
    const body = JSON.parse(String(createCall?.[1]?.body));
    expect(body.singleValueExtendedProperties).toEqual([{ id: expect.stringContaining('salesyncOperationId'), value: 'stable-operation-id' }]);
  });

  it('recovers an existing Microsoft event by its marker instead of creating a second one, when a prior attempt already tagged it', async () => {
    const { GraphCalendarProvider } = await import('../src/shared/integrations/microsoft');
    let createCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('login.microsoftonline.com')) return jsonResponse({ access_token: 'graph-token', expires_in: 3600 });
      if (url.includes('/me/events?$filter=')) return jsonResponse({ value: [{ id: 'already-tagged-event', onlineMeeting: { joinUrl: 'https://teams.test/abc' } }] });
      if (init?.method === 'POST') { createCalls++; return jsonResponse({ id: 'should-not-be-created', onlineMeeting: null }); }
      return jsonResponse({ value: [] });
    }));
    const provider = new GraphCalendarProvider(`graph-idempotent-recover-${newId()}`);

    const result = await provider.createEventIdempotent('ignored', eventInput, 'already-marked-operation-id');

    expect(result).toEqual({ externalId: 'already-tagged-event', videoLink: 'https://teams.test/abc', recoverable: false });
    expect(createCalls).toBe(0);
  });
});

describe('contact-derived meeting attendees', () => {
  const makeContact = async (owner: TestUser, emails: { value: string; label: 'work' | 'home' | 'mobile' | 'other'; primary: boolean }[]) =>
    (await call(contacts, owner, 'POST', '/contacts', { firstName: 'Linked', lastName: 'Contact', emails })).body;

  it('derives the attendee email from the linked Contact record rather than trusting the client alone', async () => {
    const contact = await makeContact(admin, [
      { value: 'secondary@example.com', label: 'other', primary: false },
      { value: 'primary@example.com', label: 'work', primary: true },
    ]);

    const created = await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Call with contact', dueDate: '2033-02-01', contactId: contact.id,
      attendeeEmails: ['extra-guest@example.com'],
    });

    expect(created.status).toBe(201);
    expect(created.body.attendeeEmails).toContain('primary@example.com');
    expect(created.body.attendeeEmails).toContain('extra-guest@example.com');
    expect(created.body.attendeeEmails).not.toContain('secondary@example.com');
  });

  it('does not invent a fallback email for a Contact with none on file', async () => {
    const contact = await makeContact(admin, []);

    const created = await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Call with emailless contact', dueDate: '2033-02-02', contactId: contact.id,
      attendeeEmails: ['explicit-guest@example.com'],
    });

    expect(created.status).toBe(201);
    expect(created.body.attendeeEmails).toEqual(['explicit-guest@example.com']);
  });

  it('includes the Contact email in the actual provider create payload sent to Google', async () => {
    const contact = await makeContact(admin, [{ value: 'invitee@example.com', label: 'work', primary: true }]);
    const account = await connectGoogleAccount(admin);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(jsonResponse({ id: 'created-event', hangoutLink: null }));
    vi.stubGlobal('fetch', fetchMock);

    await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Provider payload check', dueDate: '2033-02-03', contactId: contact.id, calendarAccountId: account.id,
    });

    const createCall = fetchMock.mock.calls[1];
    const sentBody = JSON.parse(String(createCall?.[1]?.body));
    expect(sentBody.attendees).toContainEqual({ email: 'invitee@example.com' });
  });

  it('re-derives the attendee email when the linked contact changes on update', async () => {
    const contactA = await makeContact(admin, [{ value: 'a@example.com', label: 'work', primary: true }]);
    const contactB = await makeContact(admin, [{ value: 'b@example.com', label: 'work', primary: true }]);
    const created = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Reassign contact', dueDate: '2033-02-04', contactId: contactA.id,
    })).body;
    expect(created.attendeeEmails).toContain('a@example.com');

    const updated = await call(activities, admin, 'PATCH', `/activities/${created.id}`, { contactId: contactB.id });

    expect(updated.status).toBe(200);
    expect(updated.body.attendeeEmails).toContain('b@example.com');
  });
});

describe('automatic calendar sync', () => {
  const calls: { method: string; url: string; body: Record<string, unknown> }[] = [];
  let deleteStatus = 204;
  let listed: unknown[] = [];
  const stubGoogle = () => {
    calls.length = 0; deleteStatus = 204; listed = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      calls.push({ method, url, body });
      if (method === 'DELETE') return new Response(null, { status: deleteStatus });
      if (method === 'POST') return jsonResponse({ id: body.id, hangoutLink: null });
      return jsonResponse({ items: listed, nextSyncToken: 'sync-auto' });
    }));
  };
  const runSync = async (user: TestUser) => {
    const { handler: backgroundSync } = await import('../src/handlers/background/calendar-sync');
    await runWithTenant(user.user.tenantId, () => backgroundSync());
  };
  const create = async (user: TestUser, body: Record<string, unknown>) => (await call(activities, user, 'POST', '/activities', { subject: 'Auto', dueDate: '2034-04-04', ...body })).body;

  it('sends a new activity to the owner\'s own calendar, unless Salesync only was chosen', async () => {
    const owner = await makeUser('admin');
    await connectGoogleAccount(owner);
    stubGoogle();
    expect((await create(owner, { type: 'meeting' })).externalEventId).toBeTruthy();
    expect((await create(owner, { type: 'meeting', calendarAccountId: null })).externalEventId).toBeNull();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('adds a task without guests, a video meeting or the private note', async () => {
    const owner = await makeUser('admin');
    await connectGoogleAccount(owner);
    stubGoogle();
    expect((await create(owner, { type: 'task', attendeeEmails: ['guest@example.com'], note: 'private' })).externalEventId).toBeTruthy();
    const sent = calls.find((c) => c.method === 'POST')!.body;
    expect(sent.attendees).toEqual([]);
    expect(sent.conferenceData).toBeUndefined();
    expect(sent.description).toBeUndefined();
  });

  it('retries a calendar delete that failed, until it succeeds', async () => {
    const owner = await makeUser('admin');
    await connectGoogleAccount(owner);
    stubGoogle();
    const activity = await create(owner, { type: 'meeting' });
    deleteStatus = 500;
    expect((await call(activities, owner, 'DELETE', `/activities/${activity.id}`)).status).toBe(200);
    deleteStatus = 204;
    await runSync(owner);
    await runSync(owner);
    expect(calls.filter((c) => c.method === 'DELETE' && c.url.includes(activity.externalEventId))).toHaveLength(2);
  });

  it('keeps an untimed activity untimed when the calendar reports its placeholder time', async () => {
    const owner = await makeUser('admin');
    await connectGoogleAccount(owner);
    stubGoogle();
    const activity = await create(owner, { type: 'task' });
    listed = [{ id: activity.externalEventId, summary: 'Auto', start: { dateTime: '2034-04-04T09:00:00Z' }, end: { dateTime: '2034-04-04T09:30:00Z' } }];
    await runSync(owner);
    const after = (await call(activities, owner, 'GET', `/activities/${activity.id}`)).body;
    expect(after.dueTime).toBeNull();
    expect(after.durationMinutes).toBeNull();
  });
});

describe('deleting the event in the calendar deletes the activity', () => {
  it('removes the Activity everywhere once the provider reports the event gone', async () => {
    const account = await connectGoogleAccount(admin);
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'POST') return jsonResponse({ id: 'removable-event', hangoutLink: null });
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Will be deleted upstream', dueDate: '2033-03-01', calendarAccountId: account.id,
    })).body;
    expect(activity.externalEventId).toBe('removable-event');

    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      return jsonResponse({
        items: [{ id: 'removable-event', status: 'cancelled' }],
        nextSyncToken: 'sync-after-delete',
      });
    }));
    const { handler: backgroundSync } = await import('../src/handlers/background/calendar-sync');
    await runWithTenant(admin.user.tenantId, () => backgroundSync());

    const fromActivityApi = await call(activities, admin, 'GET', `/activities/${activity.id}`);
    expect(fromActivityApi.status).toBe(404);

    const fromList = await call(activities, admin, 'GET', '/activities', undefined, { done: 'all', mine: 'true' });
    expect(fromList.body.items.map((a: { id: string }) => a.id)).not.toContain(activity.id);

    const fromCalendar = await call(calendar, admin, 'GET', '/calendar/events', undefined, { from: '2033-03-01', to: '2033-03-01' });
    expect(fromCalendar.status).toBe(200);
    expect(fromCalendar.body.items.map((a: { id: string }) => a.id)).not.toContain(activity.id);
  });
});

describe('PATCH /activities/{id} returns the state actually persisted after a calendar switch', () => {
  it('returns the post-switch persisted Activity, not the pre-switch value, when both legs succeed', async () => {
    const accountA = await connectGoogleAccount(admin);
    const accountB = await connectGoogleAccount(admin);
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (init?.method === 'POST') return jsonResponse({ id: 'new-event-after-switch', hangoutLink: null });
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Clean switch', dueDate: '2033-04-01', calendarAccountId: accountA.id,
    })).body;

    const switched = await call(activities, admin, 'PATCH', `/activities/${activity.id}`, { calendarAccountId: accountB.id });

    expect(switched.status).toBe(200);
    expect(switched.body.externalEventId).toBe('new-event-after-switch');
    expect(switched.body.calendarSyncPending).toBe(false);
    expect(switched.body.pendingOldCalendarAccountId).toBeNull();
    const stored = await call(activities, admin, 'GET', `/activities/${activity.id}`);
    expect(stored.body).toEqual(switched.body);
  });

  it('returns the pending/error state in the PATCH response when the old-event deletion fails', async () => {
    const accountA = await connectGoogleAccount(admin);
    const accountB = await connectGoogleAccount(admin);
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'DELETE') return new Response('provider unavailable', { status: 500 });
      if (init?.method === 'POST') return jsonResponse({ id: 'new-event-delete-fails', hangoutLink: null });
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Delete fails on switch', dueDate: '2033-04-02', calendarAccountId: accountA.id,
    })).body;

    const switched = await call(activities, admin, 'PATCH', `/activities/${activity.id}`, { calendarAccountId: accountB.id });

    expect(switched.status).toBe(200);
    expect(switched.body.calendarSyncPending).toBe(true);
    expect(switched.body.calendarSyncAction).toBe('delete_old');
    expect(switched.body.calendarSyncError).toBeTruthy();
    expect(switched.body.externalEventId).toBe('new-event-delete-fails');
    const stored = await call(activities, admin, 'GET', `/activities/${activity.id}`);
    expect(stored.body).toEqual(switched.body);
  });

  it('returns the pending/error state in the PATCH response when the new-event creation fails', async () => {
    const accountA = await connectGoogleAccount(admin);
    const accountB = await connectGoogleAccount(admin);
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'google-token', expires_in: 3600 });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (init?.method === 'POST') return new Response('create unavailable', { status: 503 });
      return jsonResponse({ items: [], nextSyncToken: 'sync-noop' });
    }));
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Create fails on switch', dueDate: '2033-04-03', calendarAccountId: accountA.id,
    })).body;

    const switched = await call(activities, admin, 'PATCH', `/activities/${activity.id}`, { calendarAccountId: accountB.id });

    expect(switched.status).toBe(200);
    expect(switched.body.calendarSyncPending).toBe(true);
    expect(switched.body.calendarSyncAction).toBe('create_new');
    expect(switched.body.calendarSyncError).toBeTruthy();
    expect(switched.body.externalEventId).toBeNull();
    const stored = await call(activities, admin, 'GET', `/activities/${activity.id}`);
    expect(stored.body).toEqual(switched.body);
  });
});
