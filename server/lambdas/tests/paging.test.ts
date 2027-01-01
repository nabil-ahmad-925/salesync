import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());
import { mockClient } from 'aws-sdk-client-mock';
import { AdminGetUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as activities } from '../src/handlers/activities';
import { handler as calendar } from '../src/handlers/calendar';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as inbox } from '../src/handlers/inbox';
import { handler as leads } from '../src/handlers/leads';
import { handler as notes } from '../src/handlers/notes';
import { handler as projects } from '../src/handlers/projects';
import { handler as settings } from '../src/handlers/settings';
import { handler as tenants } from '../src/handlers/tenants';
import { handler as users } from '../src/handlers/users';
import { boardColumnRepo, draftRepo, userRepo } from '../src/shared/db/repos';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { putTenant, setPlatformTenantId } from '../src/shared/domain/tenants';
import { EmailDraft } from '../src/shared/types/email';
import { newId, nowIso } from '../src/shared/db/util';

const cognito = mockClient(CognitoIdentityProviderClient);
let admin: TestUser;
const TENANT = 'test-tenant';
const pause = () => new Promise((r) => setTimeout(r, 3));

/** Reads every page, checking that none is over the limit and nothing comes twice. */
async function walk(handler: Parameters<typeof call>[0], path: string, query: Record<string, string>, limit: number) {
  const items: any[] = []; let cursor: string | null | undefined; let pages = 0; let last: any;
  do {
    last = (await call(handler, admin, 'GET', path, undefined, { ...query, limit: String(limit), ...(cursor ? { cursor } : {}) }));
    expect(last.status).toBe(200);
    expect(last.body.items.length).toBeLessThanOrEqual(limit);
    items.push(...last.body.items); cursor = last.body.nextCursor; pages += 1;
  } while (cursor && pages < 50);
  expect(cursor ?? null).toBeNull();
  expect(new Set(items.map((x) => x.id)).size).toBe(items.length);
  return { items, pages, last: last.body };
}

beforeAll(async () => {
  process.env.USER_POOL_ID = 'pool';
  await createTables();
  admin = await makeUser('admin');
});
afterAll(dropTables);

describe('record history', () => {
  let orgId: string; const made: string[] = [];
  beforeAll(async () => {
    orgId = (await call(contacts, admin, 'POST', '/organizations', { name: 'Long history' })).body.id;
    for (let i = 0; i < 7; i++) {
      const a = (await call(activities, admin, 'POST', '/activities', { type: 'call', subject: `Call ${i}`, dueDate: '2031-01-01', organizationId: orgId })).body;
      made.push(a.id); await pause();
      if (i > 1) await call(activities, admin, 'POST', `/activities/${a.id}/done`, { done: true });
    }
  });
  it('linked activities come newest first, and later pages reach the oldest', async () => {
    const first = await call(activities, admin, 'GET', '/activities', undefined, { organizationId: orgId, limit: '3' });
    expect(first.body.items.map((a: any) => a.id).sort()).toEqual(made.slice(-3).sort());
    expect((await walk(activities, '/activities', { organizationId: orgId }, 3)).items).toHaveLength(7);
  });
  it('open activities are found even when newer ones are all done', async () => {
    const open = await call(activities, admin, 'GET', '/activities', undefined, { organizationId: orgId, done: 'false', limit: '2' });
    expect(open.body.items.map((a: any) => a.id).sort()).toEqual(made.slice(0, 2).sort());
  });
  it('pinned notes are found behind newer ones, and comments can be read newest first', async () => {
    const links = { contactIds: [], organizationIds: [orgId], leadIds: [], dealIds: [] }; const ids: string[] = [];
    for (let i = 0; i < 5; i++) { ids.push((await call(notes, admin, 'POST', '/notes', { contentHtml: `<p>${i}</p>`, links, pinned: i === 0 })).body.id); await pause(); }
    expect((await call(notes, admin, 'GET', '/notes', undefined, { organizationId: orgId, pinned: 'true', limit: '2' })).body.items.map((n: any) => n.id)).toEqual([ids[0]]);
    expect((await walk(notes, '/notes', { organizationId: orgId }, 2)).items).toHaveLength(5);
    for (let i = 0; i < 5; i++) { await call(notes, admin, 'POST', `/notes/${ids[0]}/comments`, { content: String(i) }); await pause(); }
    expect((await walk(notes, `/notes/${ids[0]}/comments`, { sort: 'desc' }, 2)).items.map((c) => c.content)).toEqual(['4', '3', '2', '1', '0']);
    expect((await walk(notes, `/notes/${ids[0]}/comments`, {}, 2)).items.map((c) => c.content)).toEqual(['0', '1', '2', '3', '4']);
  });
  it('the changelog continues past its first page, newest first', async () => {
    for (let i = 0; i < 5; i++) { expect((await call(contacts, admin, 'PATCH', `/organizations/${orgId}`, { website: `https://example.com/${i}` })).status).toBe(200); await pause(); }
    const { items, pages } = await walk(notes, '/history', { entityType: 'organization', entityId: orgId }, 2);
    expect(items.length).toBeGreaterThanOrEqual(6); expect(pages).toBeGreaterThan(2);
    expect(items.map((e) => e.at)).toEqual(items.map((e) => e.at).sort().reverse());
    expect((await call(notes, admin, 'GET', '/history', undefined, { entityType: 'organization', entityId: orgId, cursor: 'rubbish' })).status).toBe(400);
  });
  it('files come newest first across pages', async () => {
    const links = { contactIds: [], organizationIds: [orgId], leadIds: [], dealIds: [] }; const ids: string[] = [];
    for (let i = 0; i < 5; i++) { ids.push((await call(notes, admin, 'POST', '/files', { name: `${i}.pdf`, mimeType: 'application/pdf', sizeBytes: 5, s3Key: `files/${TENANT}/${newId()}/${i}.pdf`, links })).body.id); await pause(); }
    expect((await walk(notes, '/files', { organizationId: orgId }, 2)).items.map((f) => f.id)).toEqual([...ids].reverse());
  });
  it('an organization lists only its own leads', async () => {
    const mine = (await call(leads, admin, 'POST', '/leads', { title: 'Ours', organizationId: orgId })).body;
    const other = (await call(contacts, admin, 'POST', '/organizations', { name: 'Other' })).body;
    await call(leads, admin, 'POST', '/leads', { title: 'Theirs', organizationId: other.id });
    expect((await walk(leads, '/leads', { organizationId: orgId }, 10)).items.map((l) => l.id)).toEqual([mine.id]);
  });
});

describe('drafts and outbox', () => {
  const account = newId();
  beforeAll(() => runWithTenant(TENANT, async () => {
    const draft = (i: number, status: string, accountId = account) => draftRepo.create(EmailDraft.parse({ id: newId(), accountId, authorId: admin.user.id, to: ['a@example.com'], cc: [], bcc: [], subject: `${status} ${i}`, bodyHtml: '', scheduledAt: null, templateId: null, links: { contactIds: [], organizationIds: [], leadIds: [], dealIds: [] }, status, error: null, createdAt: nowIso(), updatedAt: new Date(Date.UTC(2031, 0, 1, 0, i)).toISOString(), createdBy: admin.user.id, deletedAt: null }));
    for (let i = 0; i < 5; i++) await draft(i, 'draft');
    for (let i = 0; i < 6; i++) await draft(i, ['queued', 'sending', 'failed'][i % 3]!);
    await draft(99, 'failed', newId());
  }));
  it('the outbox keeps its three statuses in one order across pages, for one mailbox', async () => {
    const { items, last } = await walk(inbox, '/inbox/drafts', { box: 'outbox', accountId: account }, 4);
    expect(items.map((d) => d.subject)).toEqual(['failed 5', 'sending 4', 'queued 3', 'failed 2', 'sending 1', 'queued 0']);
    expect(last.total).toBe(6);
  });
  it('drafts carry a total', async () => {
    const r = await call(inbox, admin, 'GET', '/inbox/drafts', undefined, { accountId: account, limit: '1' });
    expect([r.body.items.length, r.body.total]).toEqual([1, 5]);
  });
});

describe('projects list view', () => {
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    const columns: string[] = [];
    for (const [i, name] of ['Kick-off', 'Delivery'].entries()) columns.push((await runWithTenant(TENANT, () => boardColumnRepo.create({ id: newId(), name, color: '#2563eb', rank: `a${i}`, createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null } as never))).id);
    const specs: [string, number, object][] = [['Banana', 0, { clientName: 'Zed' }], ['Apple', 1, { clientName: 'Yak', completedOn: '2031-01-01' }], ['Cherry', 1, { clientName: null, memberIds: [admin.user.id] }], ['Date', 0, { clientName: 'Zed', tags: ['Web'] }], ['Elder', 0, {}]];
    for (const [title, c, extra] of specs) { const r = await call(projects, admin, 'POST', '/projects', { title, columnId: columns[c], ...extra }); expect(r.status).toBe(201); ids[title] = r.body.id; await pause(); }
    await call(projects, admin, 'POST', `/projects/${ids.Elder}/archive`, { version: 0 });
  });
  const titles = async (q: Record<string, string>, limit = 2) => (await walk(projects, '/projects', q, limit)).items.map((p) => p.title);
  const filter = (...conditions: object[]) => JSON.stringify({ match: 'all', conditions });
  it('sorts the whole list before cutting pages, and leaves archived projects out', async () => {
    expect(await titles({ sort: 'title', dir: 'asc' })).toEqual(['Apple', 'Banana', 'Cherry', 'Date']);
    expect(await titles({ sort: 'created', dir: 'desc' })).toEqual(['Date', 'Cherry', 'Apple', 'Banana']);
    expect((await titles({ sort: 'phase', dir: 'asc' })).slice(0, 2).sort()).toEqual(['Apple', 'Cherry']);
    const r = await call(projects, admin, 'GET', '/projects', undefined, { sort: 'title', dir: 'asc', limit: '1' });
    expect(r.body.total).toBe(4); expect(r.body.items[0]).toMatchObject({ title: 'Apple', progress: { total: 0 }, phase: { name: 'Delivery' } });
  });
  it('filters by member, state and any shown column', async () => {
    expect(await titles({ sort: 'title', dir: 'asc', memberId: admin.user.id })).toEqual(['Cherry']);
    expect(await titles({ sort: 'title', dir: 'asc', state: 'completed' })).toEqual(['Apple']);
    expect(await titles({ sort: 'title', dir: 'asc', state: 'open' })).toEqual(['Banana', 'Cherry', 'Date']);
    expect(await titles({ sort: 'title', dir: 'asc', filter: filter({ field: 'client', operator: 'eq', value: 'zed' }, { field: 'labels', operator: 'is_empty' }) })).toEqual(['Banana']);
    expect(await titles({ sort: 'title', dir: 'asc', filter: filter({ field: 'owner', operator: 'contains', value: admin.user.name }) })).toEqual(['Cherry']);
    expect(await titles({ sort: 'title', dir: 'asc', filter: filter({ field: 'phase', operator: 'eq', value: 'kick-off' }) })).toEqual(['Banana', 'Date']);
  });
  it('the created date is the day in the viewer\'s time zone', async () => {
    const p = (await call(projects, admin, 'GET', `/projects/${ids.Date}`)).body;
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(p.createdAt));
    expect(await titles({ sort: 'title', tz: 'Pacific/Kiritimati', filter: filter({ field: 'created', operator: 'eq', value: local }) }, 10)).toContain('Date');
  });
  it('refuses a bad sort, filter, zone or cursor', async () => {
    for (const q of [{ sort: 'credentials' }, { sort: 'title', filter: '{' }, { sort: 'title', filter: '{"match":"all"}' }, { sort: 'title', tz: 'Nowhere' }, { sort: 'title', dir: 'up' }, { sort: 'title', state: 'x' }, { sort: 'title', cursor: 'zz' }, { sort: 'title', cursor: Buffer.from('{"at":-5}').toString('base64url') }] as Record<string, string>[])
      expect((await call(projects, admin, 'GET', '/projects', undefined, q)).status, JSON.stringify(q)).toBe(400);
  });
});

describe('settings and administration', () => {
  it('the team page is by name, with search, status and counts for everyone', async () => {
    const invited = new Set<string>();
    await runWithTenant(TENANT, async () => {
      for (const [i, name] of ['Zoe', 'Adam', 'Mia', 'Ben'].entries()) {
        const u = { ...admin.user, id: newId(), name, email: `${name.toLowerCase()}@team.dev`, isActive: name !== 'Mia', createdAt: new Date(Date.UTC(2031, 0, i + 1)).toISOString() };
        if (name === 'Ben') invited.add(u.email);
        await userRepo.create(u);
      }
    });
    cognito.on(AdminGetUserCommand).callsFake(async (i) => ({ Username: i.Username, UserStatus: invited.has(i.Username) ? 'FORCE_CHANGE_PASSWORD' : 'CONFIRMED', Enabled: true }));
    const all = await walk(users, '/users', { status: 'all' }, 2);
    expect(all.items.map((u) => u.name)).toEqual(['Adam', 'admin', 'Ben', 'Mia', 'Zoe']);
    expect(all.last.counts).toEqual({ all: 5, active: 3, invited: 1, deactivated: 1 });
    expect((await walk(users, '/users', { status: 'invited' }, 2)).items.map((u) => u.name)).toEqual(['Ben']);
    const found = await call(users, admin, 'GET', '/users', undefined, { status: 'all', q: 'ZOE@', limit: '10' });
    expect([found.body.items.length, found.body.total, found.body.counts.all]).toEqual([1, 1, 5]);
    expect((await call(users, admin, 'GET', '/users', undefined, { status: 'nope' })).status).toBe(400);
  });
  it('roles: built-in first; whole without a limit, in pages with one', async () => {
    for (const name of ['Zeta', 'Alpha']) expect((await call(users, admin, 'POST', '/roles', { name, description: '', color: '#2f80ed', permissions: ['deals:read'] })).status).toBe(201);
    const want = ['admin', 'manager', 'rep', 'viewer', 'Alpha', 'Zeta'];
    const whole = (await call(users, admin, 'GET', '/roles')).body;
    expect(whole.items.map((r: any) => r.name)).toEqual(want); expect(whole.nextCursor).toBeUndefined();
    expect((await walk(users, '/roles', {}, 4)).items.map((r) => r.name)).toEqual(want);
  });
  it('labels and meeting links do the same', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await call(settings, admin, 'POST', '/labels', { name: `Label ${i}`, color: '#64748b' })).status).toBe(201);
      expect((await call(calendar, admin, 'POST', '/scheduling-links', { slug: `call-${i}`, title: `Call ${i}`, durationOptions: [30], weeklyHours: { mon: [{ start: '09:00', end: '10:00' }] }, timezone: 'UTC' })).status).toBe(201);
    }
    expect((await call(settings, admin, 'GET', '/labels')).body.items).toHaveLength(5);
    expect((await walk(settings, '/labels', {}, 2)).items.map((l) => l.name)).toEqual([0, 1, 2, 3, 4].map((i) => `Label ${i}`));
    expect((await walk(calendar, '/scheduling-links', {}, 2)).items).toHaveLength(5);
  });
  it('companies are cut into pages, and only the shown ones are looked up', async () => {
    await setPlatformTenantId(TENANT);
    for (let i = 0; i < 5; i++) await putTenant({ id: newId(), name: `Co ${i}`, adminName: 'A', adminEmail: `a${i}@co.dev`, adminUserId: null, status: 'active', createdAt: new Date(Date.UTC(2031, 0, i + 1)).toISOString(), createdBy: admin.user.id });
    cognito.resetHistory();
    const first = await call(tenants, admin, 'GET', '/tenants', undefined, { limit: '2' });
    expect(first.body.items.map((c: any) => c.name)).toEqual(['Co 4', 'Co 3']); expect(first.body.total).toBeGreaterThanOrEqual(5);
    expect(cognito.commandCalls(AdminGetUserCommand)).toHaveLength(2);
    expect((await walk(tenants, '/tenants', {}, 2)).items.length).toBe(first.body.total);
  });
  it('groups of duplicates come in pages', async () => {
    for (let i = 0; i < 3; i++) for (let n = 0; n < 2; n++) expect(await call(contacts, admin, 'POST', '/contacts', { firstName: `Twin ${i}`, phones: [{ value: `+1555000${i}`, label: 'work', primary: true }] })).toMatchObject({ status: 201 });
    const page = async (cursor?: string) => (await call(contacts, admin, 'GET', '/contacts/duplicates/preview', undefined, { limit: '2', ...(cursor ? { cursor } : {}) })).body;
    const one = await page(); const two = await page(one.nextCursor);
    expect([one.items.length, one.total, two.items.length, two.nextCursor]).toEqual([2, 3, 1, null]);
  });
});
