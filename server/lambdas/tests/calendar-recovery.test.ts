import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock({ oauthClient: async () => ({ clientId: 'c', clientSecret: 's' }) }));

import { DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as activities } from '../src/handlers/activities';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as deals } from '../src/handlers/deals';
import { handler as leads } from '../src/handlers/leads';
import { handler as calendar } from '../src/handlers/calendar';
import { handler as sync } from '../src/handlers/background/calendar-sync';
import { calendarAccountRepo, contactRepo, roleRepo, userRepo } from '../src/shared/db/repos';
import { doc, tables } from '../src/shared/db/client';
import { provisionTenantDefaults } from '../src/shared/domain/tenants';
import { newId, nowIso } from '../src/shared/db/util';
import { runWithTenant } from '../src/shared/db/tenant-context';

/** A Google Calendar that remembers its events: a deleted event keeps its id and is listed as cancelled, as in the real one. */
interface Event { id: string; status: string; body: { summary: string; attendees: { email: string }[]; start: { dateTime: string; timeZone: string }; end: { dateTime: string; timeZone: string } }; seq: number }
let events: Map<string, Event>;
let refuse: string | null; // a method Google answers with 500
let seq = 0;
let lastUrl = '';
const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const offset = { UTC: '+00:00', 'Asia/Karachi': '+05:00' } as Record<string, string>;
const instant = (t: { dateTime: string; timeZone: string }) => `${t.dateTime}${offset[t.timeZone]}`;

beforeEach(() => {
  events = new Map(); refuse = null;
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? 'GET';
    if (url.includes('oauth2')) return reply({ access_token: 't', expires_in: 3600, scope: '', refresh_token: 'r', id_token: `x.${Buffer.from(JSON.stringify({ email: 'me@google.test' })).toString('base64url')}.x` });
    if (url.includes('userinfo')) return reply({ email: 'me@google.test' });
    if (method === refuse) return reply({ error: 'down' }, 500);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    const id = /\/events\/([^?]+)/.exec(url)?.[1];
    const ev = id ? events.get(id) : undefined;
    if (method !== 'GET') lastUrl = url;
    if (method === 'POST') {
      if (events.has(body.id)) return reply({ error: 'duplicate' }, 409);
      events.set(body.id, { id: body.id, status: 'confirmed', body, seq: ++seq });
      return reply({ id: body.id, status: 'confirmed' });
    }
    if (id && !ev) return reply({}, 404);
    if (method === 'DELETE') { if (ev!.status === 'cancelled') return new Response(null, { status: 410 }); ev!.status = 'cancelled'; ev!.seq = ++seq; return new Response(null, { status: 204 }); }
    if (method === 'PATCH') { Object.assign(ev!.body, body); ev!.seq = ++seq; return reply({ id }); }
    if (id) return reply({ id, status: ev!.status });
    const since = Number(new URL(url).searchParams.get('syncToken') ?? -1);
    return reply({ nextSyncToken: String(seq), items: [...events.values()].filter((e) => e.seq > since && (since >= 0 || e.status !== 'cancelled'))
      .map((e) => (e.status === 'cancelled' ? { id: e.id, status: 'cancelled' } : { id: e.id, status: e.status, summary: e.body.summary, start: { dateTime: instant(e.body.start) }, end: { dateTime: instant(e.body.end) } })) });
  }));
});
beforeAll(createTables);
afterEach(() => vi.unstubAllGlobals());
afterAll(dropTables);

const inTenant = <T,>(u: TestUser, fn: () => Promise<T>) => runWithTenant(u.user.tenantId, fn);
const connect = (u: TestUser) => inTenant(u, () => calendarAccountRepo.create({
  id: newId(), ownerId: u.user.id, provider: 'google', address: `${newId()}@google.test`, isShared: false, credentialsEnc: JSON.stringify({ provider: 'google', refreshToken: 'r' }),
  status: 'connected', statusMessage: null, calendarId: 'primary', syncToken: null, lastSyncAt: null, ownerTimezone: null, createdAt: nowIso(), updatedAt: nowIso(), createdBy: u.user.id, deletedAt: null,
}));
const add = async (u: TestUser, body: object = {}) => (await call(activities, u, 'POST', '/activities', { type: 'meeting', subject: 'M', dueDate: '2034-05-05', dueTime: '10:00', ...body })).body;
const edit = (u: TestUser, id: string, body: object) => call(activities, u, 'PATCH', `/activities/${id}`, body);
const read = (u: TestUser, id: string) => call(activities, u, 'GET', `/activities/${id}`);
const person = async (u: TestUser, email: string) => (await call(contacts, u, 'POST', '/contacts', { firstName: 'Cust', emails: [{ value: email, label: 'work', primary: true }] })).body;
const live = () => [...events.values()].filter((e) => e.status === 'confirmed');
const setZone = (u: TestUser, timezone: string | null) => inTenant(u, () => userRepo.update(u.user.id, { timezone }));
const withRole = async (permissions: string[]): Promise<TestUser> => {
  const u = await makeUser('viewer');
  const role = await inTenant(u, () => roleRepo.create({ id: newId(), name: newId(), permissions, isSystem: false, createdAt: nowIso(), updatedAt: nowIso(), createdBy: u.user.id, deletedAt: null } as never));
  await inTenant(u, () => userRepo.update(u.user.id, { roleId: role.id }));
  return { ...u, roleId: role.id };
};

describe('calendar sync recovers without losing anything', () => {
  it('puts an activity back on the same calendar as a new event, and never deletes it', async () => {
    const u = await makeUser('admin'); const account = await connect(u);
    const a = await add(u); await sync();
    for (let round = 0; round < 3; round++) {
      await edit(u, a.id, { calendarAccountId: null });
      expect(live()).toHaveLength(0);
      const back = (await edit(u, a.id, { calendarAccountId: account.id })).body;
      expect(live().map((e) => e.id)).toEqual([back.externalEventId]);
      await sync();
      expect((await read(u, a.id)).status).toBe(200);
    }
  });

  it('carries on when one change cannot be applied, and applies it once it can be', async () => {
    const u = await makeUser('admin'); const account = await connect(u);
    const c = await person(u, 'gone@cust.test');
    const bad = await add(u, { contactId: c.id }); const good = await add(u); await sync();
    const record = await inTenant(u, () => contactRepo.require(c.id));
    await inTenant(u, () => doc.send(new DeleteCommand({ TableName: tables.contacts, Key: contactRepo.metaKey(c.id) })));
    for (const a of [bad, good]) { const e = events.get(a.externalEventId)!; e.status = 'cancelled'; e.seq = ++seq; }
    await sync();
    expect((await read(u, good.id)).status).toBe(404);
    expect((await read(u, bad.id)).status).toBe(200);
    expect((await inTenant(u, () => calendarAccountRepo.require(account.id))).status).toBe('connected');
    await inTenant(u, () => contactRepo.create(record));
    await sync();
    expect((await read(u, bad.id)).status).toBe(404);
  });

  it('keeps the time here and corrects the calendar when the owner\'s time zone changes', async () => {
    const u = await makeUser('admin'); await setZone(u, null); await connect(u);
    const a = await add(u); await setZone(u, 'Asia/Karachi');
    await sync(); await sync();
    expect((await read(u, a.id)).body).toMatchObject({ dueTime: '10:00', calendarSyncPending: false });
    expect(live()[0]!.body.start).toEqual({ dateTime: '2034-05-05T10:00:00', timeZone: 'Asia/Karachi' });
    // Also when nothing about the event itself changed since the last sync.
    await setZone(u, 'UTC'); await sync();
    expect(live()[0]!.body.start.timeZone).toBe('UTC');
    expect((await read(u, a.id)).body.dueTime).toBe('10:00');
  });

  it('still follows a real move made in the calendar', async () => {
    const u = await makeUser('admin'); await setZone(u, 'Asia/Karachi'); await connect(u);
    const a = await add(u); await sync();
    Object.assign(live()[0]!.body, { start: { dateTime: '2034-05-06T14:00:00', timeZone: 'Asia/Karachi' }, end: { dateTime: '2034-05-06T15:00:00', timeZone: 'Asia/Karachi' } }); live()[0]!.seq = ++seq;
    await sync();
    expect((await read(u, a.id)).body).toMatchObject({ dueDate: '2034-05-06', dueTime: '14:00', durationMinutes: 60 });
  });

  it('keeps an edit the calendar refused, and sends it again', async () => {
    const u = await makeUser('admin'); await connect(u);
    const a = await add(u); refuse = 'PATCH';
    expect((await edit(u, a.id, { dueTime: '16:00' })).body).toMatchObject({ dueTime: '16:00', calendarSyncPending: true, calendarSyncAction: 'update_event' });
    await sync();
    expect((await read(u, a.id)).body).toMatchObject({ dueTime: '16:00', calendarSyncPending: true });
    refuse = null; await sync();
    expect(live()[0]!.body.start.dateTime).toBe('2034-05-05T16:00:00');
    expect((await read(u, a.id)).body).toMatchObject({ dueTime: '16:00', calendarSyncPending: false, calendarSyncError: null });
  });

  it('picks up the same account when a calendar is disconnected and connected again', async () => {
    const u = await makeUser('admin');
    const signIn = async () => (await call(calendar, u, 'POST', '/integrations/google/callback', { code: 'c', redirectUri: 'https://app.test/x', state: Buffer.from(JSON.stringify({ u: u.user.id, k: ['calendar'] })).toString('base64url') })).body.calendar;
    const first = await signIn();
    const [a, b] = [await add(u), await add(u)];
    expect((await call(calendar, u, 'DELETE', `/integrations/accounts/${first.id}`)).status).toBe(200);
    await call(activities, u, 'DELETE', `/activities/${a.id}`); // while disconnected
    expect(live()).toHaveLength(2);
    expect((await signIn()).id).toBe(first.id);
    await sync();
    expect(live().map((e) => e.id)).toEqual([b.externalEventId]);
    await call(activities, u, 'DELETE', `/activities/${b.id}`);
    expect(live()).toHaveLength(0);
  });
});

describe('who an activity reaches', () => {
  it('emails an invite to the contact, whether linked directly, through a lead or deal, or as a participant', async () => {
    const u = await makeUser('admin'); await connect(u);
    await inTenant(u, () => provisionTenantDefaults()).catch(() => undefined);
    const [direct, viaLead, extra, later] = [await person(u, 'direct@c.test'), await person(u, 'lead@c.test'), await person(u, 'extra@c.test'), await person(u, 'later@c.test')];
    const guests = () => live().at(-1)!.body.attendees.map((g) => g.email).sort();
    const a = await add(u, { contactId: direct.id, participantIds: [extra.id] });
    expect(guests()).toEqual(['direct@c.test', 'extra@c.test']);
    expect(lastUrl).toContain('sendUpdates=all');
    const lead = (await call(leads, u, 'POST', '/leads', { title: 'L', contactId: viaLead.id })).body;
    await add(u, { leadId: lead.id, type: 'call' });
    expect(guests()).toEqual(['lead@c.test']);
    // Taking a guest off stays; linking someone new invites them.
    const next = (await edit(u, a.id, { attendeeEmails: ['direct@c.test'], participantIds: [extra.id, later.id] })).body;
    expect(next.attendeeEmails.sort()).toEqual(['direct@c.test', 'later@c.test']);
  });

  it('refuses a calendar that belongs to someone else, and uses none for a role without a calendar', async () => {
    const owner = await makeUser('admin'); const account = await connect(owner); const rep = await makeUser('rep');
    const post = (u: TestUser, body: object) => call(activities, u, 'POST', '/activities', { type: 'task', subject: 'T', dueDate: '2034-05-05', ...body });
    expect((await post(rep, { calendarAccountId: account.id })).status).toBe(404);
    const mine = (await post(rep, {})).body;
    expect((await edit(rep, mine.id, { calendarAccountId: account.id })).status).toBe(404);
    expect((await post(owner, { calendarAccountId: account.id })).status).toBe(201);
    const limited = await withRole(['activities:read', 'activities:create']); await connect(limited);
    expect((await post(limited, {})).body).toMatchObject({ calendarAccountId: null, externalEventId: null });
    expect((await post(owner, { ownerId: limited.user.id })).body.calendarAccountId).toBeNull();
  });
});

describe('records shown inside other records', () => {
  it('gives a role that cannot open contacts or organizations their names only', async () => {
    const admin = await makeUser('admin');
    await inTenant(admin, () => provisionTenantDefaults()).catch(() => undefined);
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'Acme', website: 'https://secret.test' })).body;
    const c = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Sara', lastName: 'K', organizationId: org.id, emails: [{ value: 'secret@c.test', label: 'work', primary: true }] })).body;
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'L', contactId: c.id, organizationId: org.id })).body;
    const pipeline = (await call(deals, admin, 'GET', '/pipelines')).body.items[0];
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'D', pipelineId: pipeline.id, stageId: pipeline.stages[0].id, contactId: c.id, organizationId: org.id, participantIds: [], value: { amount: 1, currency: 'USD' } })).body;
    const cases = [
      ['leads:read', leads, `/leads/${lead.id}`], ['deals:read', deals, `/deals/${deal.id}`], ['contacts:read', contacts, `/contacts/${c.id}`], ['organizations:read', contacts, `/organizations/${org.id}`],
    ] as const;
    for (const [permission, handler, path] of cases) {
      const res = await call(handler, await withRole([permission]), 'GET', path);
      expect(res.status).toBe(200);
      if (permission !== 'contacts:read') expect(JSON.stringify(res.body)).not.toContain('secret@c.test');
      if (permission !== 'organizations:read') { expect(JSON.stringify(res.body)).not.toContain('secret.test"'); expect(res.body.organization.name).toBe('Acme'); }
      const shown = res.body.contact ?? res.body.contacts?.[0];
      if (shown) expect(shown).toMatchObject({ id: c.id, name: 'Sara K', emails: [] });
      expect(JSON.stringify((await call(handler, admin, 'GET', path)).body)).toContain('secret');
    }
  });
});
