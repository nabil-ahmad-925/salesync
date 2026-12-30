import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as activities } from '../src/handlers/activities';
import { handler as contacts } from '../src/handlers/contacts';

let admin: TestUser;
let rep: TestUser;
let rep2: TestUser;
let viewer: TestUser;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin');
  rep = await makeUser('rep');
  rep2 = await makeUser('rep');
  viewer = await makeUser('viewer');
});

afterAll(dropTables);

describe('activities', () => {
  it('rejects malformed and missing linked contacts on create and update', async () => {
    const malformed = await call(activities, admin, 'POST', '/activities', {
      type: 'task', subject: 'Bad ID', dueDate: '2031-01-01', contactId: 'not-an-id',
    });
    expect(malformed.status).toBe(400);

    const missingId = '0'.repeat(26);
    const missing = await call(activities, admin, 'POST', '/activities', {
      type: 'task', subject: 'Missing contact', dueDate: '2031-01-01', contactId: missingId,
    });
    expect(missing.status).toBe(404);

    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Existing' })).body;
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'task', subject: 'Valid activity', dueDate: '2031-01-01', contactId: contact.id,
    })).body;
    expect((await call(activities, admin, 'PATCH', `/activities/${activity.id}`, { participantIds: [missingId] })).status).toBe(404);
    expect((await call(activities, admin, 'GET', `/activities/${activity.id}`)).body.participantIds).toEqual([]);
  });

  it('adds and removes participant links while keeping each contact activity count in sync', async () => {
    const ownerContact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Primary' })).body;
    const participant = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Participant' })).body;
    const activity = (await call(activities, admin, 'POST', '/activities', {
      type: 'meeting', subject: 'Review', dueDate: '2031-02-01', contactId: ownerContact.id,
    })).body;

    expect((await call(contacts, admin, 'GET', `/contacts/${ownerContact.id}`)).body.totalActivities).toBe(1);
    expect((await call(contacts, admin, 'GET', `/contacts/${participant.id}`)).body.totalActivities).toBe(0);
    const updated = await call(activities, admin, 'PATCH', `/activities/${activity.id}`, { participantIds: [participant.id] });
    expect(updated.status).toBe(200);
    expect((await call(activities, admin, 'GET', '/activities', undefined, { contactId: participant.id })).body.items.map((a: any) => a.id)).toContain(activity.id);
    expect((await call(contacts, admin, 'GET', `/contacts/${participant.id}`)).body.totalActivities).toBe(1);

    await call(activities, admin, 'PATCH', `/activities/${activity.id}`, { participantIds: [] });
    expect((await call(contacts, admin, 'GET', `/contacts/${participant.id}`)).body.totalActivities).toBe(0);
    expect((await call(contacts, admin, 'GET', `/contacts/${ownerContact.id}`)).body.totalActivities).toBe(1);
  });

  it('filters open, completed, and all activities; keeps completion counters idempotent', async () => {
    const open = (await call(activities, admin, 'POST', '/activities', {
      type: 'task', subject: 'Open first', dueDate: '2032-01-05',
    })).body;
    const completed = (await call(activities, admin, 'POST', '/activities', {
      type: 'call', subject: 'Complete later', dueDate: '2032-01-10',
    })).body;
    await call(activities, admin, 'POST', `/activities/${completed.id}/done`, {});
    await call(activities, admin, 'POST', `/activities/${completed.id}/done`, {});

    const query = (done: string) => call(activities, admin, 'GET', '/activities', undefined, {
      done, from: '2032-01-01', to: '2032-01-31',
    });
    expect((await query('false')).body.items.map((a: any) => a.id)).toEqual([open.id]);
    expect((await query('true')).body.items.map((a: any) => a.id)).toEqual([completed.id]);
    expect((await query('all')).body.items.map((a: any) => a.id)).toEqual([open.id, completed.id]);
    expect((await query('unknown')).status).toBe(400);

    const reopened = await call(activities, admin, 'POST', `/activities/${completed.id}/done`, { done: false });
    expect(reopened.body).toMatchObject({ done: false, doneAt: null });
    expect((await query('false')).body.items.map((a: any) => a.id)).toEqual([open.id, completed.id]);
  });

  it('allows reps to delete their own activity but not another owner’s activity', async () => {
    const anotherOwner = (await call(activities, admin, 'POST', '/activities', {
      type: 'task', subject: 'Admin owned', dueDate: '2032-02-01',
    })).body;
    const repOwned = (await call(activities, rep, 'POST', '/activities', {
      type: 'task', subject: 'Rep owned', dueDate: '2032-02-02',
    })).body;

    expect((await call(activities, rep, 'DELETE', `/activities/${anotherOwner.id}`)).status).toBe(403);
    expect((await call(activities, rep, 'DELETE', `/activities/${repOwned.id}`)).status).toBe(200);
    expect((await call(activities, admin, 'GET', `/activities/${repOwned.id}`)).status).toBe(404);
  });
});

describe('activities: input hardening', () => {
  const base = { type: 'task', subject: 'Hardening', dueDate: '2031-03-01' };
  const make = async (extra: Record<string, unknown> = {}) => (await call(activities, admin, 'POST', '/activities', { ...base, ...extra })).body;

  it('trims the subject and rejects a whitespace-only subject on create and update', async () => {
    const created = await call(activities, admin, 'POST', '/activities', { ...base, subject: '   Trim me   ' });
    expect(created.status).toBe(201);
    expect(created.body.subject).toBe('Trim me');
    expect((await call(activities, admin, 'POST', '/activities', { ...base, subject: '     ' })).status).toBe(400);
    expect((await call(activities, admin, 'PATCH', `/activities/${created.body.id}`, { subject: '     ' })).status).toBe(400);
  });

  it('rejects impossible dates and times, accepts the boundaries', async () => {
    for (const dueDate of ['2031-02-30', '2031-13-45', '2031-02-29']) {
      expect((await call(activities, admin, 'POST', '/activities', { ...base, dueDate })).status).toBe(400);
    }
    for (const dueTime of ['25:00', '12:60', '24:00', '99:99', '9:00']) {
      expect((await call(activities, admin, 'POST', '/activities', { ...base, dueTime })).status).toBe(400);
    }
    for (const dueTime of ['00:00', '23:59', '09:05']) {
      expect((await call(activities, admin, 'POST', '/activities', { ...base, dueTime })).status).toBe(201);
    }
    const a = await make();
    expect((await call(activities, admin, 'PATCH', `/activities/${a.id}`, { dueTime: '99:99' })).status).toBe(400);
    expect((await call(activities, admin, 'PATCH', `/activities/${a.id}`, { dueDate: '2031-02-30' })).status).toBe(400);
  });

  it('rejects unknown or inactive owners on create and update', async () => {
    const missing = '0'.repeat(26);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, ownerId: missing })).status).toBe(400);
    const a = await make();
    expect((await call(activities, admin, 'PATCH', `/activities/${a.id}`, { ownerId: missing })).status).toBe(400);
    const ok = await call(activities, admin, 'PATCH', `/activities/${a.id}`, { ownerId: rep.user.id });
    expect(ok.status).toBe(200);
    expect(ok.body.ownerId).toBe(rep.user.id);
  });

  it('stores duplicate participants and attendee e-mails once', async () => {
    const c = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Dup participant' })).body;
    const created = await call(activities, admin, 'POST', '/activities', { ...base, participantIds: [c.id, c.id] });
    expect(created.body.participantIds).toEqual([c.id]);
    expect((await call(contacts, admin, 'GET', `/contacts/${c.id}`)).body.totalActivities).toBe(1);
    const patched = await call(activities, admin, 'PATCH', `/activities/${created.body.id}`, { attendeeEmails: ['same@example.com', 'same@example.com'], participantIds: [c.id, c.id] });
    expect(patched.body.attendeeEmails).toEqual(['same@example.com']);
    expect(patched.body.participantIds).toEqual([c.id]);
  });

  it('bounds location, videoLink, attendees and participants, and videoLink must be an http(s) URL', async () => {
    expect((await call(activities, admin, 'POST', '/activities', { ...base, location: 'l'.repeat(2001) })).status).toBe(400);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, location: 'l'.repeat(2000) })).status).toBe(201);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, videoLink: 'this is not a link' })).status).toBe(400);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, videoLink: 'javascript:alert(1)' })).status).toBe(400);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, videoLink: 'https://meet.example.com/abc' })).status).toBe(201);
    const emails = Array.from({ length: 101 }, (_, i) => `qa${i}@example.com`);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, attendeeEmails: emails })).status).toBe(400);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, attendeeEmails: emails.slice(0, 100) })).status).toBe(201);
    expect((await call(activities, admin, 'POST', '/activities', { ...base, ownerId: null })).status).toBe(400);
  });

  it('rejects bad list filters: dates, ids and cursors', async () => {
    const list = (query: Record<string, string>) => call(activities, admin, 'GET', '/activities', undefined, query);
    expect((await list({ from: 'not-a-date' })).status).toBe(400);
    expect((await list({ to: '2031-99-99' })).status).toBe(400);
    expect((await list({ contactId: 'abc' })).status).toBe(400);
    expect((await list({ dealId: 'abc' })).status).toBe(400);
    expect((await list({ contactId: 'a'.repeat(3000) })).status).toBe(400);
    expect((await list({ contactId: '0'.repeat(26) })).status).toBe(200);
    expect((await list({ cursor: 'this-is-not-a-cursor' })).status).toBe(400);
    const wrongShape = Buffer.from(JSON.stringify({ a: 1 })).toString('base64url');
    expect((await list({ contactId: '0'.repeat(26), cursor: wrongShape })).status).toBe(400);
    expect((await list({ mine: 'true', cursor: wrongShape })).status).toBe(400);
    expect((await list({ done: 'true', cursor: wrongShape })).status).toBe(400);
    expect((await list({ cursor: wrongShape })).status).toBe(400);
  });

  it('answers 404 (not 500) for an id that cannot exist', async () => {
    const huge = 'a'.repeat(3000);
    expect((await call(activities, admin, 'GET', `/activities/${huge}`)).status).toBe(404);
    expect((await call(activities, admin, 'PATCH', `/activities/${huge}`, { note: 'x' })).status).toBe(404);
    expect((await call(activities, admin, 'POST', `/activities/${huge}/done`, {})).status).toBe(404);
    expect((await call(activities, admin, 'DELETE', `/activities/${huge}`)).status).toBe(404);
    expect((await call(activities, admin, 'GET', '/activities/not-an-id')).status).toBe(404);
  });
});

describe('activities: only the owner (or an admin) can edit or complete', () => {
  const base = { type: 'task', subject: 'Owner rules', dueDate: '2031-03-01' };
  const create = async (who: TestUser, extra: Record<string, unknown> = {}) => (await call(activities, who, 'POST', '/activities', { ...base, ...extra })).body;

  it('a rep cannot edit or complete an activity owned by someone else, and the activity stays unchanged', async () => {
    const owned = await create(rep);
    expect((await call(activities, rep2, 'PATCH', `/activities/${owned.id}`, { subject: 'hijacked' })).status).toBe(403);
    expect((await call(activities, rep2, 'POST', `/activities/${owned.id}/done`, {})).status).toBe(403);
    expect((await call(activities, rep2, 'PATCH', `/activities/${owned.id}`, { ownerId: rep2.user.id })).status).toBe(403);
    const after = (await call(activities, admin, 'GET', `/activities/${owned.id}`)).body;
    expect(after).toMatchObject({ subject: 'Owner rules', done: false, ownerId: rep.user.id });
  });

  it('the owner can edit and complete their own activity', async () => {
    const owned = await create(rep);
    expect((await call(activities, rep, 'PATCH', `/activities/${owned.id}`, { subject: 'mine, edited' })).body.subject).toBe('mine, edited');
    expect((await call(activities, rep, 'POST', `/activities/${owned.id}/done`, {})).body.done).toBe(true);
    expect((await call(activities, rep, 'POST', `/activities/${owned.id}/done`, { done: false })).body.done).toBe(false);
  });

  it('being the creator is not enough: ownership decides', async () => {
    const forAdmin = await create(rep, { ownerId: admin.user.id });
    expect(forAdmin.createdBy).toBe(rep.user.id);
    expect((await call(activities, rep, 'PATCH', `/activities/${forAdmin.id}`, { subject: 'x' })).status).toBe(403);
    expect((await call(activities, rep, 'POST', `/activities/${forAdmin.id}/done`, {})).status).toBe(403);
  });

  it('an admin can edit, complete and reassign anyone\'s activity; the old owner then loses access', async () => {
    const owned = await create(rep);
    expect((await call(activities, admin, 'PATCH', `/activities/${owned.id}`, { subject: 'admin edit' })).status).toBe(200);
    expect((await call(activities, admin, 'POST', `/activities/${owned.id}/done`, {})).status).toBe(200);
    expect((await call(activities, admin, 'PATCH', `/activities/${owned.id}`, { ownerId: rep2.user.id })).status).toBe(200);
    expect((await call(activities, rep, 'PATCH', `/activities/${owned.id}`, { subject: 'no longer mine' })).status).toBe(403);
    expect((await call(activities, rep2, 'PATCH', `/activities/${owned.id}`, { subject: 'now mine' })).status).toBe(200);
  });

  it('a viewer still cannot edit or complete, and a repeated "done" by a non-owner is still refused', async () => {
    const owned = await create(rep);
    expect((await call(activities, viewer, 'PATCH', `/activities/${owned.id}`, { subject: 'x' })).status).toBe(403);
    expect((await call(activities, viewer, 'POST', `/activities/${owned.id}/done`, {})).status).toBe(403);
    await call(activities, rep, 'POST', `/activities/${owned.id}/done`, {});
    expect((await call(activities, rep2, 'POST', `/activities/${owned.id}/done`, {})).status).toBe(403);
  });
});
