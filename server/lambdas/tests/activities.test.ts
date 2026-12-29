import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as activities } from '../src/handlers/activities';
import { handler as contacts } from '../src/handlers/contacts';

let admin: TestUser;
let rep: TestUser;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin');
  rep = await makeUser('rep');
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
