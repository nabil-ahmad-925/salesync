import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as calendar } from '../src/handlers/calendar';

let admin: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); });
afterAll(dropTables);
const req = (method: string, path: string, body?: unknown, query?: Record<string, string>) => call(calendar, admin, method, path, body, query);
const hours = { mon: [{ start: '09:00', end: '17:00' }] };
const link = (over: Record<string, unknown> = {}) => ({ slug: `s-${Math.random().toString(36).slice(2, 10)}`, title: 'Intro', durationOptions: [30], weeklyHours: hours, timezone: 'Asia/Karachi', ...over });

describe('scheduling links', () => {
  it('can be created with only some weekdays', async () => {
    expect((await req('POST', '/scheduling-links', link())).status).toBe(201);
  });
  it('keep slugs unique on edit', async () => {
    const a = (await req('POST', '/scheduling-links', link({ slug: 'taken-slug' }))).body;
    const b = (await req('POST', '/scheduling-links', link())).body;
    expect((await req('PATCH', `/scheduling-links/${b.id}`, { slug: 'taken-slug' })).status).toBe(400);
    expect((await req('PATCH', `/scheduling-links/${a.id}`, { slug: 'taken-slug', title: 'x' })).status).toBe(200);
  });
  it('reject values that cannot produce slots', async () => {
    const bad = [
      { timezone: 'Mars/Base' }, { weeklyHours: { mon: [{ start: 'abc', end: '17:00' }] } }, { weeklyHours: { mon: [{ start: '17:00', end: '09:00' }] } },
      { weeklyHours: { mon: [{ start: '09:00', end: '25:00' }] } }, { title: '   ' }, { title: 't'.repeat(201) }, { durationOptions: [100000] },
      { bufferMinutes: 100000 }, { maxDaysAhead: 100000 },
    ];
    for (const over of bad) expect((await req('POST', '/scheduling-links', link(over))).status, JSON.stringify(over).slice(0, 60)).toBe(400);
  });
});

describe('bad requests are 4xx, never 500', () => {
  it('calendar events range', async () => {
    for (const query of [{ from: '2031-02-02', to: '2031-01-01' }, { from: 'abc', to: 'def' }, { from: 'x'.repeat(3000), to: '2031-01-01' }]) {
      expect((await req('GET', '/calendar/events', undefined, query)).status, query.from.slice(0, 20)).toBe(400);
    }
    expect((await req('GET', '/calendar/events', undefined, { from: '2031-01-01', to: '2031-01-01' })).status).toBe(200);
  });
  it('huge ids', async () => {
    const huge = 'z'.repeat(3000);
    for (const [m, p] of [['PATCH', `/scheduling-links/${huge}`], ['DELETE', `/scheduling-links/${huge}`], ['GET', `/scheduling-links/${huge}/slots`], ['DELETE', `/integrations/accounts/${huge}`]] as const) {
      expect((await req(m, p, m === 'PATCH' ? {} : undefined)).status, `${m} ${p.slice(0, 30)}`).toBe(404);
    }
  });
  it('tampered sign-in state', async () => {
    for (const state of ['null', '"x"', JSON.stringify({ u: admin.user.id }), '7']) {
      const body = { code: 'c', state: Buffer.from(state).toString('base64url'), redirectUri: 'https://a.example/cb' };
      expect((await req('POST', '/integrations/google/callback', body)).status, state).toBe(400);
    }
  });
});
