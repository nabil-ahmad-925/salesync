import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock({}));

import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { handler as inbox } from '../src/handlers/inbox';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as deals } from '../src/handlers/deals';
import { emailAccountRepo, threadRepo, roleRepo, userRepo } from '../src/shared/db/repos';
import { newId, nowIso } from '../src/shared/db/util';
import { clearPermissionCache } from '../src/shared/http/permissions';
import { emptyLinks } from '../src/shared/types/primitives';
import type { EmailAccount } from '../src/shared/types/accounts';
import type { EmailThread } from '../src/shared/types/email';

const TENANT = 'test-tenant';
let admin: TestUser; let manager: TestUser; let rep: TestUser; let viewer: TestUser;
let dealA: string; let dealB: string; let contactId: string;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); manager = await makeUser('manager'); rep = await makeUser('rep'); viewer = await makeUser('viewer');
  const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: 'Default' })).body;
  const mk = async (title: string) => (await call(deals, admin, 'POST', '/deals', { title, pipelineId: pipeline.id, stageId: pipeline.stages[0].id, value: { amount: 10, currency: 'USD' } })).body.id as string;
  dealA = await mk('A'); dealB = await mk('B');
  contactId = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'C', lastName: 'One' })).body.id;
});
afterAll(dropTables);

const makeAccount = (owner: TestUser, isShared = false): Promise<EmailAccount> => runWithTenant(TENANT, () => emailAccountRepo.create({
  id: newId(), ownerId: owner.user.id, provider: 'google', address: `${newId()}@example.com`, isShared,
  scopes: [], credentialsEnc: 'enc:secret', status: 'connected', statusMessage: null, syncCursor: null, lastSyncAt: null, visibility: 'shared', setupPending: false, syncSince: null, syncFolders: null,
  createdAt: nowIso(), updatedAt: nowIso(), createdBy: owner.user.id, deletedAt: null,
}));
const makeThread = (account: EmailAccount, links: EmailThread['links'] = emptyLinks(), folder: 'inbox' | 'archive' = 'inbox'): Promise<EmailThread> =>
  runWithTenant(TENANT, () => threadRepo.create({
    id: newId(), accountId: account.id, providerThreadId: newId(), subject: 'Hello', snippet: 'Hi', participants: [{ email: 'them@example.com' }],
    folder, isUnread: true, messageCount: 1, lastMessageAt: nowIso(), links, linksTruncated: false,
    ownerId: account.ownerId, createdAt: nowIso(), updatedAt: nowIso(), createdBy: account.ownerId, deletedAt: null,
  }));
const HUGE = 'x'.repeat(3000);

describe('ids that cannot exist are a 404, never a 500', () => {
  const cases: [string, string, unknown?][] = [
    ['GET', '/inbox/threads/'], ['POST', '/inbox/threads/', { links: { contactIds: [], organizationIds: [], leadIds: [], dealIds: [] } }], ['POST', '/inbox/threads/', { archive: true }],
    ['GET', '/inbox/drafts/'], ['PATCH', '/inbox/drafts/', { subject: 's' }], ['DELETE', '/inbox/drafts/'], ['POST', '/inbox/drafts/'],
    ['PATCH', '/email-templates/', { name: 'n' }], ['DELETE', '/email-templates/'],
  ];
  for (const [method, base, body] of cases) {
    it(`${method} ${base}{huge id}`, async () => {
      const suffix = base.startsWith('/inbox/threads') && method === 'POST' ? (body && 'archive' in (body as object) ? `${HUGE}/archive` : `${HUGE}/link`) : base.endsWith('drafts/') && method === 'POST' ? `${HUGE}/send` : HUGE;
      const r = await call(inbox, admin, method, base + suffix, body);
      expect(r.status, JSON.stringify(r.body)).toBe(404);
    });
  }
});

describe('thread links', () => {
  it('the same deal listed twice is stored and counted once', async () => {
    const acct = await makeAccount(admin);
    const t = await makeThread(acct);
    const r = await call(inbox, admin, 'POST', `/inbox/threads/${t.id}/link`, { links: { contactIds: [], organizationIds: [], leadIds: [], dealIds: [dealA, dealA] } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.links.dealIds).toEqual([dealA]);
    const deal = await call(deals, admin, 'GET', `/deals/${dealA}`);
    expect(deal.body.emailMessagesCount).toBe(1);
  });
  it('removing a link lowers the deal counter back', async () => {
    const acct = await makeAccount(admin);
    const t = await makeThread(acct);
    await call(inbox, admin, 'POST', `/inbox/threads/${t.id}/link`, { links: { ...emptyLinks(), dealIds: [dealB] } });
    const before = (await call(deals, admin, 'GET', `/deals/${dealB}`)).body.emailMessagesCount;
    await call(inbox, admin, 'POST', `/inbox/threads/${t.id}/link`, { links: emptyLinks() });
    const after = (await call(deals, admin, 'GET', `/deals/${dealB}`)).body.emailMessagesCount;
    expect(before - after).toBe(1);
  });
  it('a missing links object is 400', async () => {
    const acct = await makeAccount(admin);
    const t = await makeThread(acct);
    expect((await call(inbox, admin, 'POST', `/inbox/threads/${t.id}/link`, {})).status).toBe(400);
  });
  it('a malformed id inside links is 400', async () => {
    const acct = await makeAccount(admin);
    const t = await makeThread(acct);
    const r = await call(inbox, admin, 'POST', `/inbox/threads/${t.id}/link`, { links: { ...emptyLinks(), contactIds: ['nope'] } });
    expect(r.status).toBe(400);
  });
  it('a link to a contact works and shows up on the contact thread list', async () => {
    const acct = await makeAccount(admin);
    const t = await makeThread(acct);
    expect((await call(inbox, admin, 'POST', `/inbox/threads/${t.id}/link`, { links: { ...emptyLinks(), contactIds: [contactId] } })).status).toBe(200);
    const list = await call(inbox, admin, 'GET', '/inbox/threads', undefined, { contactId });
    expect(list.body.items.map((x: { id: string }) => x.id)).toContain(t.id);
  });
});

describe('archive and link need access to the mailbox, not just to a linked record', () => {
  it('a user who can only see the thread through a linked contact cannot archive it', async () => {
    const acct = await makeAccount(admin);
    const t = await makeThread(acct, { ...emptyLinks(), contactIds: [contactId] });
    expect((await call(inbox, manager, 'GET', `/inbox/threads/${t.id}`)).status).toBe(200);
    const r = await call(inbox, manager, 'POST', `/inbox/threads/${t.id}/archive`, { archive: true });
    expect(r.status).toBe(403);
    const still = await call(inbox, admin, 'GET', `/inbox/threads/${t.id}`);
    expect(still.body.thread.folder).toBe('inbox');
  });
  it('a user of a shared mailbox can archive', async () => {
    const acct = await makeAccount(admin, true);
    const t = await makeThread(acct);
    expect((await call(inbox, manager, 'POST', `/inbox/threads/${t.id}/archive`, { archive: true })).status).toBe(200);
  });
  it('archive with a non-boolean flag is 400', async () => {
    const acct = await makeAccount(admin);
    const t = await makeThread(acct);
    expect((await call(inbox, admin, 'POST', `/inbox/threads/${t.id}/archive`, { archive: 'yes' })).status).toBe(400);
  });
});

describe('thread list', () => {
  it('a garbage cursor is 400', async () => {
    const acct = await makeAccount(admin);
    expect((await call(inbox, admin, 'GET', '/inbox/threads', undefined, { accountId: acct.id, cursor: '!!!' })).status).toBe(400);
  });
  it('a cursor for another list is 400', async () => {
    const acct = await makeAccount(admin);
    const cursor = Buffer.from(JSON.stringify({ foo: 'bar' })).toString('base64url');
    expect((await call(inbox, admin, 'GET', '/inbox/threads', undefined, { accountId: acct.id, cursor })).status).toBe(400);
  });
  it('limit outside 1-100 is clamped, junk limit falls back to the default', async () => {
    const acct = await makeAccount(admin);
    for (const limit of ['0', '-5', '1000', 'abc']) {
      expect((await call(inbox, admin, 'GET', '/inbox/threads', undefined, { accountId: acct.id, limit })).status).toBe(200);
    }
  });
  it('someone else\'s private mailbox id returns an empty list, not their threads', async () => {
    const acct = await makeAccount(admin);
    await makeThread(acct);
    const r = await call(inbox, rep, 'GET', '/inbox/threads', undefined, { accountId: acct.id });
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([]);
  });
  it('a malformed dealId filter is 400', async () => {
    const r = await call(inbox, admin, 'GET', '/inbox/threads', undefined, { dealId: 'nope' });
    expect(r.status).toBe(400);
  });
  it('sent folder paginates with a cursor', async () => {
    const acct = await makeAccount(admin);
    const r = await call(inbox, admin, 'GET', '/inbox/threads', undefined, { accountId: acct.id, folder: 'sent', limit: '1' });
    expect(r.status).toBe(200);
  });
});

describe('drafts', () => {
  const base = async () => ({ accountId: (await makeAccount(admin)).id });
  it('rejects a non-email recipient, a long subject, an oversized body and a bad date', async () => {
    const b = await base();
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, to: ['not-an-email'] })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, subject: 's'.repeat(999) })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, bodyHtml: 'x'.repeat(100_001) })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, scheduledAt: 'tomorrow' })).status).toBe(400);
  });
  it('caps the number of recipients so the draft always fits in the database', async () => {
    const b = await base();
    const many = Array.from({ length: 101 }, (_, i) => `u${i}@example.com`);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, to: many })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, cc: many })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, bcc: many })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, to: many.slice(0, 100) })).status).toBe(201);
  });
  it('a recipient listed twice is stored once', async () => {
    const b = await base();
    const r = await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, to: ['a@example.com', 'A@example.com', 'a@example.com'] });
    expect(r.status).toBe(201);
    expect(r.body.to).toEqual(['a@example.com']);
  });
  it('a template id that does not exist is 404; one you can use is accepted', async () => {
    const b = await base();
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, templateId: newId() })).status).toBe(404);
    const tpl = (await call(inbox, admin, 'POST', '/email-templates', { name: 'T', bodyHtml: '<p>x</p>' })).body;
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, templateId: tpl.id })).status).toBe(201);
    const other = (await call(inbox, rep, 'POST', '/email-templates', { name: 'Mine', bodyHtml: '<p>x</p>' })).body;
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, templateId: other.id })).status).toBe(404);
  });
  it('cannot draft from a mailbox that is not yours or shared with you', async () => {
    const b = await base();
    expect((await call(inbox, rep, 'POST', '/inbox/drafts', b)).status).toBe(403);
    expect((await call(inbox, admin, 'POST', '/inbox/drafts', { accountId: newId() })).status).toBe(403);
  });
  it('another user cannot read, edit, delete or send your draft', async () => {
    const b = await base();
    const d = (await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, to: ['a@example.com'] })).body;
    for (const [m, p, body] of [['GET', `/inbox/drafts/${d.id}`], ['PATCH', `/inbox/drafts/${d.id}`, { subject: 'x' }], ['DELETE', `/inbox/drafts/${d.id}`], ['POST', `/inbox/drafts/${d.id}/send`, {}]] as const) {
      expect((await call(inbox, rep, m, p, body)).status, `${m} ${p}`).toBe(403);
    }
  });
  it('send needs a recipient; a second send is refused; a queued draft cannot be edited', async () => {
    const b = await base();
    const empty = (await call(inbox, admin, 'POST', '/inbox/drafts', b)).body;
    expect((await call(inbox, admin, 'POST', `/inbox/drafts/${empty.id}/send`, {})).status).toBe(400);
    const d = (await call(inbox, admin, 'POST', '/inbox/drafts', { ...b, to: ['a@example.com'], scheduledAt: '2099-01-01T00:00:00.000Z' })).body;
    expect((await call(inbox, admin, 'POST', `/inbox/drafts/${d.id}/send`, {})).status).toBe(200);
    expect((await call(inbox, admin, 'POST', `/inbox/drafts/${d.id}/send`, {})).status).toBe(400);
    expect((await call(inbox, admin, 'PATCH', `/inbox/drafts/${d.id}`, { subject: 'late' })).status).toBe(400);
  });
  it('sending is refused once the mailbox is no longer available to you', async () => {
    const acct = await makeAccount(manager, true);
    const d = (await call(inbox, admin, 'POST', '/inbox/drafts', { accountId: acct.id, to: ['a@example.com'], scheduledAt: '2099-01-01T00:00:00.000Z' })).body;
    await runWithTenant(TENANT, () => emailAccountRepo.update(acct.id, { isShared: false }));
    expect((await call(inbox, admin, 'POST', `/inbox/drafts/${d.id}/send`, {})).status).toBe(403);
  });
  it('a deleted draft is gone', async () => {
    const b = await base();
    const d = (await call(inbox, admin, 'POST', '/inbox/drafts', b)).body;
    expect((await call(inbox, admin, 'DELETE', `/inbox/drafts/${d.id}`)).status).toBe(200);
    expect((await call(inbox, admin, 'GET', `/inbox/drafts/${d.id}`)).status).toBe(404);
    expect((await call(inbox, admin, 'DELETE', `/inbox/drafts/${d.id}`)).status).toBe(404);
  });
  it('drafts list only shows your own', async () => {
    const b = await base();
    const d = (await call(inbox, admin, 'POST', '/inbox/drafts', b)).body;
    const mine = await call(inbox, admin, 'GET', '/inbox/drafts');
    expect(mine.body.items.map((x: { id: string }) => x.id)).toContain(d.id);
    const theirs = await call(inbox, rep, 'GET', '/inbox/drafts');
    expect(theirs.body.items.map((x: { id: string }) => x.id)).not.toContain(d.id);
  });
});

describe('templates', () => {
  it('rename keeps the subject and sharing', async () => {
    const t = (await call(inbox, admin, 'POST', '/email-templates', { name: 'Welcome', subject: 'Hello', bodyHtml: '<p>x</p>', isShared: true })).body;
    const r = await call(inbox, admin, 'PATCH', `/email-templates/${t.id}`, { name: 'Welcome 2' });
    expect(r.status).toBe(200);
    expect(r.body.subject).toBe('Hello');
    expect(r.body.isShared).toBe(true);
    expect(r.body.bodyHtml).toBe('<p>x</p>');
  });
  it('an empty update changes nothing', async () => {
    const t = (await call(inbox, admin, 'POST', '/email-templates', { name: 'Keep', subject: 'S', bodyHtml: '<p>b</p>', isShared: true })).body;
    const r = await call(inbox, admin, 'PATCH', `/email-templates/${t.id}`, {});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'Keep', subject: 'S', bodyHtml: '<p>b</p>', isShared: true });
  });
  it('rejects a blank or oversized name/subject/body', async () => {
    expect((await call(inbox, admin, 'POST', '/email-templates', { name: '   ', bodyHtml: 'x' })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/email-templates', { name: 'n'.repeat(201), bodyHtml: 'x' })).status).toBe(400);
    expect((await call(inbox, admin, 'POST', '/email-templates', { name: 'n', subject: 's'.repeat(999), bodyHtml: 'x' })).status).toBe(400);
    const t = (await call(inbox, admin, 'POST', '/email-templates', { name: 'ok', bodyHtml: 'x' })).body;
    expect((await call(inbox, admin, 'PATCH', `/email-templates/${t.id}`, { name: '' })).status).toBe(400);
    expect((await call(inbox, admin, 'PATCH', `/email-templates/${t.id}`, { name: 'n'.repeat(201) })).status).toBe(400);
  });
  it('pages newest first, and searches and filters across every page', async () => {
    const tag = `Pg${newId()}`; const mk = async (as: TestUser, n: number, isShared: boolean) => (await call(inbox, as, 'POST', '/email-templates', { name: `${tag} ${n}`, subject: n === 1 ? 'Rare' : 'Plain', bodyHtml: 'x', isShared })).body.id as string;
    const ids: string[] = []; for (let n = 0; n < 7; n++) ids.push(await mk(admin, n, n % 2 === 0));
    const hidden = await mk(rep, 7, false); const fromRep = await mk(rep, 8, true);
    const walk = async (query: Record<string, string>) => {
      const seen: string[] = []; let cursor: string | undefined;
      for (let i = 0; i < 30; i++) {
        const r = await call(inbox, admin, 'GET', '/email-templates', undefined, { limit: '2', ...query, ...(cursor ? { cursor } : {}) });
        expect(r.status).toBe(200); expect(r.body.items.length).toBeLessThanOrEqual(2);
        seen.push(...r.body.items.map((x: { id: string }) => x.id)); cursor = r.body.nextCursor ?? undefined; if (!cursor) break;
      }
      return seen;
    };
    const newest = [...ids].reverse();
    expect(await walk({ q: tag })).toEqual([fromRep, ...newest]);
    expect(await walk({ q: tag, show: 'mine' })).toEqual(newest);
    expect(await walk({ q: tag, show: 'shared' })).toEqual([fromRep, ids[6], ids[4], ids[2], ids[0]]);
    expect(await walk({ q: 'rare' })).toEqual([ids[1]]);
    expect(await walk({})).not.toContain(hidden);
    const names = (await call(inbox, admin, 'GET', '/email-templates', undefined, { q: tag })).body.items.map((x: { name: string }) => x.name);
    expect(names).toHaveLength(8); expect(names).toEqual([...names].sort());
    expect((await call(inbox, admin, 'GET', '/email-templates', undefined, { show: 'other' })).status).toBe(400);
    expect((await call(inbox, admin, 'GET', '/email-templates', undefined, { limit: '2', cursor: 'junk' })).status).toBe(400);
  });
  it('only the owner edits or deletes; shared templates are visible to others', async () => {
    const t = (await call(inbox, admin, 'POST', '/email-templates', { name: 'Shared', bodyHtml: 'x', isShared: true })).body;
    const p = (await call(inbox, admin, 'POST', '/email-templates', { name: 'Private', bodyHtml: 'x' })).body;
    const list = (await call(inbox, rep, 'GET', '/email-templates')).body.items.map((x: { id: string }) => x.id);
    expect(list).toContain(t.id); expect(list).not.toContain(p.id);
    expect((await call(inbox, rep, 'PATCH', `/email-templates/${t.id}`, { name: 'hack' })).status).toBe(403);
    expect((await call(inbox, rep, 'DELETE', `/email-templates/${t.id}`)).status).toBe(403);
    expect((await call(inbox, admin, 'DELETE', `/email-templates/${t.id}`)).status).toBe(200);
    expect((await call(inbox, admin, 'DELETE', `/email-templates/${t.id}`)).status).toBe(404);
  });
});

describe('permissions', () => {
  it('a role without inbox:own is refused everywhere', async () => {
    const noInbox = await runWithTenant(TENANT, async () => {
      const roleId = newId(); const now = nowIso();
      await roleRepo.create({ id: roleId, name: 'NoInbox', permissions: ['contacts:read'], isSystem: false, createdAt: now, updatedAt: now, createdBy: roleId, deletedAt: null });
      clearPermissionCache();
      const id = newId();
      const user = { id, tenantId: TENANT, email: `n-${id.slice(-4).toLowerCase()}@test.dev`, name: 'n', roleId, isActive: true, avatarUrl: null, timezone: 'UTC', lastLoginAt: now, createdAt: now, updatedAt: now, createdBy: id, deletedAt: null };
      await userRepo.create(user);
      return { user, roleId };
    });
    for (const [m, p] of [['GET', '/inbox/threads'], ['GET', '/inbox/drafts'], ['POST', '/inbox/drafts'], ['GET', '/email-templates'], ['POST', '/email-templates']] as const) {
      expect((await call(inbox, noInbox, m, p, m === 'POST' ? {} : undefined)).status, `${m} ${p}`).toBe(403);
    }
  });
  it('a viewer has no inbox permission', async () => {
    expect((await call(inbox, viewer, 'GET', '/inbox/threads')).status).toBe(403);
  });
});
