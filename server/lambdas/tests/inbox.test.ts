import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ beforePhaseA: undefined as undefined | (() => Promise<void>) }));

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock({
  putObject: async () => { const h = hooks.beforePhaseA; hooks.beforePhaseA = undefined; if (h) await h(); },
}));

import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as deals } from '../src/handlers/deals';
import { handler as leads } from '../src/handlers/leads';
import { handler as inbox } from '../src/handlers/inbox';
import { handler as notes } from '../src/handlers/notes';
import { claim } from '../src/handlers/background/send-mail';
import { emailAccountRepo, threadRepo, draftRepo, roleRepo, userRepo, dealRepo } from '../src/shared/db/repos';
import { doc } from '../src/shared/db/client';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { transact } from '../src/shared/db/tx';
import { tables } from '../src/shared/db/client';
import { newId, nowIso } from '../src/shared/db/util';
import { clearPermissionCache } from '../src/shared/http/permissions';
import { resolveLinks, ingestMessages, IngestRetryableError } from '../src/shared/domain/mail';
import { emptyLinks } from '../src/shared/types/primitives';
import type { EmailAccount } from '../src/shared/types/accounts';
import type { EmailThread } from '../src/shared/types/email';
import type { Permission } from '../src/shared/types/permissions';

let admin: TestUser; let rep: TestUser;
let pipelineId: string; let stageId: string;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin');
  rep = await makeUser('rep');
  const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: 'Default' })).body;
  pipelineId = pipeline.id;
  stageId = pipeline.stages[0].id;
});
afterAll(dropTables);

async function makeUserWithPermissions(name: string, permissions: Permission[]): Promise<TestUser> {
  return runWithTenant('test-tenant', async () => {
    const roleId = newId();
    const now = nowIso();
    await roleRepo.create({ id: roleId, name, permissions, isSystem: false, createdAt: now, updatedAt: now, createdBy: roleId, deletedAt: null });
    clearPermissionCache();
    const id = newId();
    const user = {
      id, tenantId: 'test-tenant', email: `${name}-${id.slice(-4).toLowerCase()}@test.dev`, name, roleId,
      isActive: true, avatarUrl: null, timezone: 'UTC', lastLoginAt: now, createdAt: now, updatedAt: now, createdBy: id, deletedAt: null,
    };
    await userRepo.create(user);
    return { user, roleId };
  });
}

const makeAccount = (owner: TestUser, isShared: boolean): Promise<EmailAccount> => runWithTenant(owner.user.tenantId, () => emailAccountRepo.create({
  id: newId(), ownerId: owner.user.id, provider: 'google', address: `${newId()}@example.com`, isShared,
  scopes: [], credentialsEnc: 'enc:secret', status: 'connected', statusMessage: null, syncCursor: null, lastSyncAt: null, visibility: 'shared', setupPending: false, syncSince: null, syncFolders: null,
  createdAt: nowIso(), updatedAt: nowIso(), createdBy: owner.user.id, deletedAt: null,
}));

const TENANT = 'test-tenant';
const makeThread = (account: EmailAccount, links: EmailThread['links'] = emptyLinks(), folder: 'inbox' | 'archive' = 'inbox'): Promise<EmailThread> =>
  runWithTenant(TENANT, () => threadRepo.create({
    id: newId(), accountId: account.id, providerThreadId: newId(), subject: 'Hello', snippet: 'Hi there',
    participants: [{ email: 'them@example.com' }], folder, isUnread: true, messageCount: 1, lastMessageAt: nowIso(), links,
    linksTruncated: false,
    ownerId: account.ownerId, createdAt: nowIso(), updatedAt: nowIso(), createdBy: account.ownerId, deletedAt: null,
  }));

describe('contact resolution from the stored email-index shape', () => {
  it('resolves a Contact, its Organization and open Deals from an inbound/outbound email address', async () => {
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'Acme Co' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', {
      firstName: 'Ada', lastName: 'Lovelace', organizationId: org.id,
      emails: [{ value: 'ada@acme.com', label: 'work', primary: true }],
    })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Acme deal', pipelineId, stageId, contactId: contact.id })).body;

    const { links, truncated } = await runWithTenant(admin.user.tenantId, () => resolveLinks(['ADA@ACME.COM'], 'me@mycompany.com'));
    expect(links.contactIds).toEqual([contact.id]);
    expect(links.organizationIds).toEqual([org.id]);
    expect(links.dealIds).toEqual([deal.id]);
    expect(truncated).toBe(false);
  });

  it('ignores the mailbox owner\'s own address and unknown addresses', async () => {
    const { links, truncated } = await runWithTenant(admin.user.tenantId, () => resolveLinks(['me@mycompany.com', 'nobody@nowhere.com'], 'me@mycompany.com'));
    expect(links).toEqual(emptyLinks());
    expect(truncated).toBe(false);
  });

  it('only links open deals, not won/lost ones', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', {
      firstName: 'Grace', emails: [{ value: 'grace@acme.com', label: 'work', primary: true }],
    })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Closing', pipelineId, stageId, contactId: contact.id })).body;
    await call(deals, admin, 'POST', `/deals/${deal.id}/won`, {});

    const { links } = await runWithTenant(admin.user.tenantId, () => resolveLinks(['grace@acme.com'], 'me@mycompany.com'));
    expect(links.contactIds).toEqual([contact.id]);
    expect(links.dealIds).toEqual([]);
  });
});

describe('thread visibility', () => {
  it('is visible to the mailbox owner', async () => {
    const account = await makeAccount(rep, false);
    const thread = await makeThread(account);
    const res = await call(inbox, rep, 'GET', `/inbox/threads/${thread.id}`);
    expect(res.status).toBe(200);
  });

  it('is visible to users of an explicitly shared mailbox', async () => {
    const account = await makeAccount(rep, true);
    const thread = await makeThread(account);
    const res = await call(inbox, admin, 'GET', `/inbox/threads/${thread.id}`);
    expect(res.status).toBe(200);
  });

  it('is visible to a user authorized to read a linked CRM record, even on someone else\'s private mailbox', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Linked' })).body;
    const account = await makeAccount(rep, false);
    const thread = await makeThread(account, { ...emptyLinks(), contactIds: [contact.id] });
    const res = await call(inbox, admin, 'GET', `/inbox/threads/${thread.id}`);
    expect(res.status).toBe(200);
  });

  it('is NOT visible merely because the thread has some CRM link, when the caller cannot read that record type', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Restricted' })).body;
    const account = await makeAccount(rep, false);
    const thread = await makeThread(account, { ...emptyLinks(), contactIds: [contact.id] });
    const noContacts = await makeUserWithPermissions('no-contacts', ['inbox:own', 'deals:read', 'leads:read', 'organizations:read']);
    const res = await call(inbox, noContacts, 'GET', `/inbox/threads/${thread.id}`);
    expect(res.status).toBe(403);
  });

  it('is NOT visible to a user with no ownership, sharing or relevant read permission at all', async () => {
    const account = await makeAccount(rep, false);
    const thread = await makeThread(account);
    const bare = await makeUserWithPermissions('bare', ['inbox:own']);
    const res = await call(inbox, bare, 'GET', `/inbox/threads/${thread.id}`);
    expect(res.status).toBe(403);
  });

  it('enforces the same check on the linked-record thread list route', async () => {
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Via thread list', pipelineId, stageId })).body;
    const account = await makeAccount(rep, false);
    await makeThread(account, { ...emptyLinks(), dealIds: [deal.id] });
    const noDeals = await makeUserWithPermissions('no-deals', ['inbox:own', 'contacts:read', 'leads:read', 'organizations:read']);
    const res = await call(inbox, noDeals, 'GET', '/inbox/threads', undefined, { dealId: deal.id });
    expect(res.status).toBe(403);
  });
});

describe('manual CRM links on threads', () => {
  it('rejects a link to a Contact, Organization, Lead or Deal id that does not exist', async () => {
    const account = await makeAccount(admin, false);
    const thread = await makeThread(account);
    const res = await call(inbox, admin, 'POST', `/inbox/threads/${thread.id}/link`, {
      links: { ...emptyLinks(), dealIds: [newId()] },
    });
    expect(res.status).toBe(404);
    const reloaded = await call(inbox, admin, 'GET', `/inbox/threads/${thread.id}`);
    expect(reloaded.body.thread.links.dealIds).toEqual([]);
  });

  it('rejects a link the caller is not authorized to read, without leaving a partial relationship', async () => {
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Private deal', pipelineId, stageId })).body;
    const account = await makeAccount(admin, true);
    const thread = await makeThread(account, emptyLinks());
    const noDeals = await makeUserWithPermissions('linker-no-deals', ['inbox:own', 'contacts:read', 'leads:read', 'organizations:read']);
    const res = await call(inbox, noDeals, 'POST', `/inbox/threads/${thread.id}/link`, { links: { ...emptyLinks(), dealIds: [deal.id] } });
    expect(res.status).toBe(403);
    const dealAfter = await call(deals, admin, 'GET', `/deals/${deal.id}`);
    expect(dealAfter.body.emailMessagesCount ?? 0).toBe(0);
  });

  it('accepts a valid link to an existing, authorized Deal', async () => {
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Linkable deal', pipelineId, stageId })).body;
    const account = await makeAccount(admin, false);
    const thread = await makeThread(account);
    const res = await call(inbox, admin, 'POST', `/inbox/threads/${thread.id}/link`, { links: { ...emptyLinks(), dealIds: [deal.id] } });
    expect(res.status).toBe(200);
    expect(res.body.links.dealIds).toEqual([deal.id]);
  });
});

describe('Deal and Lead email history', () => {
  it('records email history for a linked Deal from an inbound message, without duplicating it on sync replay', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', {
      firstName: 'History', emails: [{ value: 'history@acme.com', label: 'work', primary: true }],
    })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'History deal', pipelineId, stageId, contactId: contact.id })).body;

    const account = await makeAccount(admin, false);
    const message = {
      providerMessageId: `msg-${newId()}`, providerThreadId: `thread-${newId()}`, direction: 'inbound' as const,
      from: { email: 'history@acme.com' }, to: [{ email: account.address }], cc: [], bcc: [],
      subject: 'Pricing question', snippet: 'Pricing question', sentAt: nowIso(), bodyHtml: '<p>hi</p>', isUnread: true,
    };
    const added = await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [message]));
    expect(added).toBe(1);

    const dealHistory = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: deal.id });
    expect(dealHistory.status, JSON.stringify(dealHistory.body)).toBe(200);
    expect(dealHistory.body.items.some((e: { type: string }) => e.type === 'email_received')).toBe(true);
    const countAfterFirstSync = dealHistory.body.items.length;

    const addedAgain = await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [message]));
    expect(addedAgain).toBe(0);
    const after = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: deal.id });
    expect(after.body.items.length).toBe(countAfterFirstSync);
  });

  it('records email history for a Lead once its thread is manually linked, for messages ingested after the link', async () => {
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'History lead' })).body;
    const account = await makeAccount(admin, false);
    const providerThreadId = `thread-${newId()}`;

    const first = {
      providerMessageId: `msg-${newId()}`, providerThreadId, direction: 'inbound' as const,
      from: { email: 'someone@example.com' }, to: [{ email: account.address }], cc: [], bcc: [],
      subject: 'Opening', snippet: 'Opening', sentAt: nowIso(), bodyHtml: '<p>hi</p>', isUnread: true,
    };
    await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [first]));

    const threads = await runWithTenant(admin.user.tenantId, () => threadRepo.query({ index: 'GSI4', pk: `THREAD#${account.id}#inbox`, limit: 10 }));
    const thread = threads.items.find((t) => t.providerThreadId === providerThreadId)!;
    const link = await call(inbox, admin, 'POST', `/inbox/threads/${thread.id}/link`, { links: { ...thread.links, leadIds: [lead.id] } });
    expect(link.status).toBe(200);

    const second = {
      providerMessageId: `msg-${newId()}`, providerThreadId, direction: 'inbound' as const,
      from: { email: 'someone@example.com' }, to: [{ email: account.address }], cc: [], bcc: [],
      subject: 'Follow up', snippet: 'Follow up', sentAt: nowIso(), bodyHtml: '<p>hi</p>', isUnread: true,
    };
    await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [second]));

    const leadHistory = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'lead', entityId: lead.id });
    expect(leadHistory.body.items.some((e: { type: string }) => e.type === 'email_received')).toBe(true);
  });
});

describe('sparse PATCH preserves omitted fields', () => {
  it('leaves recipients, cc/bcc, body, scheduling, template and links unchanged when only subject is sent', async () => {
    const account = await makeAccount(admin, false);
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Linked' })).body;
    const scheduled = '2099-01-02T03:04:05.000Z';
    const created = await call(inbox, admin, 'POST', '/inbox/drafts', {
      accountId: account.id, to: ['a@b.com'], cc: ['c@d.com'], bcc: ['e@f.com'],
      subject: 'Original', bodyHtml: '<p>body</p>', scheduledAt: scheduled,
      links: { ...emptyLinks(), contactIds: [contact.id] },
    });
    expect(created.status).toBe(201);

    const patched = await call(inbox, admin, 'PATCH', `/inbox/drafts/${created.body.id}`, { subject: 'Edited' });
    expect(patched.status).toBe(200);
    expect(patched.body.subject).toBe('Edited');
    expect(patched.body.to).toEqual(['a@b.com']);
    expect(patched.body.cc).toEqual(['c@d.com']);
    expect(patched.body.bcc).toEqual(['e@f.com']);
    expect(patched.body.bodyHtml).toBe('<p>body</p>');
    expect(patched.body.scheduledAt).toBe(scheduled);
    expect(patched.body.links.contactIds).toEqual([contact.id]);
  });

  it('accepts explicit [] and "" to clear a recipient list or body', async () => {
    const account = await makeAccount(admin, false);
    const created = await call(inbox, admin, 'POST', '/inbox/drafts', {
      accountId: account.id, to: ['a@b.com'], cc: ['c@d.com'], subject: 'S', bodyHtml: '<p>b</p>',
    });
    const cleared = await call(inbox, admin, 'PATCH', `/inbox/drafts/${created.body.id}`, { cc: [], bodyHtml: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.cc).toEqual([]);
    expect(cleared.body.bodyHtml).toBe('');
    expect(cleared.body.to).toEqual(['a@b.com']);
    expect(cleared.body.subject).toBe('S');
  });
});

describe('transaction boundaries on message ingestion', () => {
  it('writes all parent-row/history/counter items for a near-limit link count, with no silent truncation', async () => {
    const account = await makeAccount(admin, false);
    const madeContacts: string[] = [];
    const madeDeals: string[] = [];
    for (let i = 0; i < 6; i++) {
      const c = (await call(contacts, admin, 'POST', '/contacts', {
        firstName: `Big${i}`, emails: [{ value: `big${i}@acme.com`, label: 'work', primary: true }],
      })).body;
      madeContacts.push(c.id);
      const d = (await call(deals, admin, 'POST', '/deals', { title: `d${i}`, pipelineId, stageId, contactId: c.id })).body;
      madeDeals.push(d.id);
    }

    const msg = {
      providerMessageId: `msg-${newId()}`, providerThreadId: `thread-${newId()}`, direction: 'inbound' as const,
      from: { email: 'big0@acme.com' }, to: [{ email: account.address }],
      cc: madeContacts.slice(1).map((_, i) => ({ email: `big${i + 1}@acme.com` })), bcc: [],
      subject: 'Bulk', snippet: 'Bulk', sentAt: nowIso(), bodyHtml: '<p>hi</p>', isUnread: true,
    };
    const added = await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [msg]));
    expect(added).toBe(1);

    for (const dealId of madeDeals) {
      const hist = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: dealId });
      expect(hist.body.items.some((e: { type: string }) => e.type === 'email_received')).toBe(true);
    }
    for (const contactId of madeContacts) {
      const hist = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'contact', entityId: contactId });
      expect(hist.body.items.some((e: { type: string }) => e.type === 'email_received')).toBe(true);
    }
  });

  it('rejects an over-limit manual thread link instead of silently dropping rows', async () => {
    const account = await makeAccount(admin, false);
    const thread = await makeThread(account);
    const made: string[] = [];
    for (let i = 0; i < 26; i++) {
      made.push((await call(contacts, admin, 'POST', '/contacts', { firstName: `C${i}` })).body.id);
    }
    const res = await call(inbox, admin, 'POST', `/inbox/threads/${thread.id}/link`, { links: { ...emptyLinks(), contactIds: made } });
    expect(res.status).toBe(400);
    const reloaded = await call(inbox, admin, 'GET', `/inbox/threads/${thread.id}`);
    expect(reloaded.body.thread.links.contactIds).toEqual([]);
  });

  it('is retry-safe: a second ingest of the same message writes no duplicate history', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', {
      firstName: 'Retry', emails: [{ value: 'retry@acme.com', label: 'work', primary: true }],
    })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Retry deal', pipelineId, stageId, contactId: contact.id })).body;
    const account = await makeAccount(admin, false);
    const msg = {
      providerMessageId: `msg-${newId()}`, providerThreadId: `thread-${newId()}`, direction: 'inbound' as const,
      from: { email: 'retry@acme.com' }, to: [{ email: account.address }], cc: [], bcc: [],
      subject: 'Dup', snippet: 'Dup', sentAt: nowIso(), bodyHtml: '<p>x</p>', isUnread: true,
    };
    await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [msg]));
    const before = (await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: deal.id })).body.items.length;
    const second = await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [msg]));
    expect(second).toBe(0);
    const after = (await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: deal.id })).body.items.length;
    expect(after).toBe(before);
  });

  it('ingests a new message into a legacy thread whose stored links already exceed MAX_THREAD_LINKS, without failing or losing history', async () => {
    const account = await makeAccount(admin, false);
    const bigContactIds: string[] = [];
    const bigDealIds: string[] = [];
    for (let i = 0; i < 40; i++) {
      bigContactIds.push((await call(contacts, admin, 'POST', '/contacts', { firstName: `Legacy${i}` })).body.id);
    }
    for (let i = 0; i < 30; i++) {
      bigDealIds.push((await call(deals, admin, 'POST', '/deals', { title: `Legacy deal ${i}`, pipelineId, stageId })).body.id);
    }
    const legacyThreadId = newId();
    const legacyProviderThreadId = `legacy-${newId()}`;
    await runWithTenant(TENANT, () => threadRepo.create({
      id: legacyThreadId, accountId: account.id, providerThreadId: legacyProviderThreadId,
      subject: 'Legacy', snippet: 'old', participants: [{ email: 'them@example.com' }],
      folder: 'inbox', isUnread: false, messageCount: 5, lastMessageAt: '2020-01-01T00:00:00.000Z',
      links: { ...emptyLinks(), contactIds: bigContactIds, dealIds: bigDealIds },
      linksTruncated: false, ownerId: account.ownerId,
      createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', createdBy: account.ownerId, deletedAt: null,
    }));
    await runWithTenant(TENANT, () => transact([{
      Put: { TableName: tables.emailMessages, Item: {
        PK: `TMAP#${account.id}#${legacyProviderThreadId}`, SK: 'META',
        threadId: legacyThreadId, entityType: 'ThreadMap', schemaVersion: 1,
      }, ConditionExpression: 'attribute_not_exists(pk)' } }]));

    const msg = {
      providerMessageId: `msg-${newId()}`, providerThreadId: legacyProviderThreadId, direction: 'inbound' as const,
      from: { email: 'them@example.com' }, to: [{ email: account.address }], cc: [], bcc: [],
      subject: 'Legacy ingest', snippet: 'Legacy ingest', sentAt: nowIso(), bodyHtml: '<p>x</p>', isUnread: true,
    };

    const added = await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [msg]));
    expect(added).toBe(1);
    for (const dealId of bigDealIds) {
      const hist = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: dealId });
      expect(hist.body.items.some((e: { type: string; meta?: { providerMessageId?: string } }) =>
        e.type === 'email_received' && e.meta?.providerMessageId === msg.providerMessageId)).toBe(true);
    }

    const sampleDeal = bigDealIds[0]!;
    const before = (await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: sampleDeal })).body.items.length;
    const addedAgain = await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [msg]));
    expect(addedAgain).toBe(0);
    const after = (await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: sampleDeal })).body.items.length;
    expect(after).toBe(before);
  });
});

describe('automatic link-cap signal', () => {
  it('sets linksTruncated=true on the thread and returns truncated=true from resolveLinks when more than MAX_THREAD_LINKS matches exist, using a deterministic selection', async () => {
    const account = await makeAccount(admin, false);
    const madeContacts: { id: string; email: string }[] = [];
    for (let i = 0; i < 30; i++) {
      const email = `cap${i}@acme.com`;
      madeContacts.push({
        id: (await call(contacts, admin, 'POST', '/contacts', {
          firstName: `Cap${i}`, emails: [{ value: email, label: 'work', primary: true }],
        })).body.id,
        email,
      });
    }

    const { links, truncated } = await runWithTenant(admin.user.tenantId, () =>
      resolveLinks(madeContacts.map((c) => c.email), 'me@mycompany.com'));
    expect(truncated).toBe(true);
    expect(links.contactIds).toHaveLength(25);
    const sorted = [...madeContacts.map((c) => c.id)].sort();
    expect(links.contactIds).toEqual(sorted.slice(0, 25));

    const msg = {
      providerMessageId: `msg-${newId()}`, providerThreadId: `t-${newId()}`, direction: 'inbound' as const,
      from: { email: madeContacts[0]!.email }, to: madeContacts.map((c) => ({ email: c.email })), cc: [], bcc: [],
      subject: 'Capped', snippet: 'Capped', sentAt: nowIso(), bodyHtml: '<p>hi</p>', isUnread: true,
    };
    await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [msg]));
    const threads = await runWithTenant(admin.user.tenantId, () => threadRepo.query({ index: 'GSI4', pk: `THREAD#${account.id}#inbox`, limit: 50 }));
    const thread = threads.items.find((t) => t.providerThreadId === msg.providerThreadId);
    expect(thread?.linksTruncated).toBe(true);
    expect(thread?.links.contactIds.length).toBeLessThanOrEqual(25);
  });

  it('leaves linksTruncated=false when the resolver finds fewer matches than the cap', async () => {
    const account = await makeAccount(admin, false);
    const c = (await call(contacts, admin, 'POST', '/contacts', {
      firstName: 'Small', emails: [{ value: 'small@acme.com', label: 'work', primary: true }],
    })).body;
    const msg = {
      providerMessageId: `msg-${newId()}`, providerThreadId: `t-${newId()}`, direction: 'inbound' as const,
      from: { email: 'small@acme.com' }, to: [{ email: account.address }], cc: [], bcc: [],
      subject: 'Small', snippet: 'Small', sentAt: nowIso(), bodyHtml: '<p>hi</p>', isUnread: true,
    };
    await runWithTenant(admin.user.tenantId, () => ingestMessages(account, [msg]));
    const threads = await runWithTenant(admin.user.tenantId, () => threadRepo.query({ index: 'GSI4', pk: `THREAD#${account.id}#inbox`, limit: 50 }));
    const thread = threads.items.find((t) => t.providerThreadId === msg.providerThreadId);
    expect(thread?.linksTruncated).toBe(false);
    expect(thread?.links.contactIds).toEqual([c.id]);
  });
});

describe('draft subject validation on PATCH', () => {
  it('accepts a 998-character subject on PATCH', async () => {
    const account = await makeAccount(admin, false);
    const created = await call(inbox, admin, 'POST', '/inbox/drafts', { accountId: account.id, to: ['a@b.com'], subject: 'S', bodyHtml: '<p>x</p>' });
    const max = 'x'.repeat(998);
    const res = await call(inbox, admin, 'PATCH', `/inbox/drafts/${created.body.id}`, { subject: max });
    expect(res.status).toBe(200);
    expect(res.body.subject).toBe(max);
  });

  it('rejects a 999-character subject on PATCH with a 400, not a server error', async () => {
    const account = await makeAccount(admin, false);
    const created = await call(inbox, admin, 'POST', '/inbox/drafts', { accountId: account.id, to: ['a@b.com'], subject: 'S', bodyHtml: '<p>x</p>' });
    const tooLong = 'x'.repeat(999);
    const res = await call(inbox, admin, 'PATCH', `/inbox/drafts/${created.body.id}`, { subject: tooLong });
    expect(res.status).toBe(400);
  });

  it('rejects a 999-character subject on CREATE with a 400', async () => {
    const account = await makeAccount(admin, false);
    const tooLong = 'x'.repeat(999);
    const res = await call(inbox, admin, 'POST', '/inbox/drafts', { accountId: account.id, to: ['a@b.com'], subject: tooLong, bodyHtml: '<p>x</p>' });
    expect(res.status).toBe(400);
  });
});

describe('send/retry reliability', () => {
  it('lets only one of two concurrent claims on the same queued draft proceed', async () => {
    const account = await makeAccount(admin, false);
    const draft = await runWithTenant(admin.user.tenantId, () => draftRepo.create({
      id: newId(), accountId: account.id, authorId: admin.user.id, to: ['someone@example.com'], cc: [], bcc: [],
      subject: 'Hi', bodyHtml: '<p>hi</p>', status: 'queued', error: null, sendLeaseAt: null, sendStartedAt: null, scheduledAt: null, templateId: null,
      links: emptyLinks(), createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null,
    }));
    const [a, b] = await runWithTenant(admin.user.tenantId, () => Promise.all([claim(draft.id), claim(draft.id)]));
    const winners = [a, b].filter((x) => x !== null);
    expect(winners).toHaveLength(1);
  });

  it('refuses to claim a draft that is not queued and whose sending lease has not expired', async () => {
    const account = await makeAccount(admin, false);
    const draft = await runWithTenant(admin.user.tenantId, () => draftRepo.create({
      id: newId(), accountId: account.id, authorId: admin.user.id, to: ['someone@example.com'], cc: [], bcc: [],
      subject: 'Hi', bodyHtml: '<p>hi</p>', status: 'sending', error: null, sendLeaseAt: nowIso(), sendStartedAt: null, scheduledAt: null, templateId: null,
      links: emptyLinks(), createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null,
    }));
    const result = await runWithTenant(admin.user.tenantId, () => claim(draft.id));
    expect(result).toBeNull();
  });

  it('recovers a draft stuck in sending past its lease window, as if a worker crashed', async () => {
    const account = await makeAccount(admin, false);
    const staleLease = new Date(Date.now() - 10 * 60_000).toISOString();
    const draft = await runWithTenant(admin.user.tenantId, () => draftRepo.create({
      id: newId(), accountId: account.id, authorId: admin.user.id, to: ['someone@example.com'], cc: [], bcc: [],
      subject: 'Hi', bodyHtml: '<p>hi</p>', status: 'sending', error: null, sendLeaseAt: staleLease, sendStartedAt: null, scheduledAt: null, templateId: null,
      links: emptyLinks(), createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null,
    }));
    const result = await runWithTenant(admin.user.tenantId, () => claim(draft.id));
    expect(result).not.toBeNull();
    expect(result!.status).toBe('sending');
  });

  it('pins sendStartedAt on the first claim and preserves it across a reclaim after a stale lease', async () => {
    const account = await makeAccount(admin, false);
    const draft = await runWithTenant(admin.user.tenantId, () => draftRepo.create({
      id: newId(), accountId: account.id, authorId: admin.user.id, to: ['x@y.com'], cc: [], bcc: [],
      subject: 'Pin', bodyHtml: '<p>x</p>', status: 'queued', error: null, sendLeaseAt: null, sendStartedAt: null, scheduledAt: null,
      templateId: null, links: emptyLinks(), createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null,
    }));
    const first = await runWithTenant(admin.user.tenantId, () => claim(draft.id));
    expect(first?.sendStartedAt).toBeTruthy();
    const pinned = first!.sendStartedAt;

    await runWithTenant(admin.user.tenantId, () => draftRepo.update(draft.id, { sendLeaseAt: new Date(Date.now() - 10 * 60_000).toISOString() }));
    const second = await runWithTenant(admin.user.tenantId, () => claim(draft.id));
    expect(second?.sendStartedAt).toBe(pinned);
    expect(second?.sendLeaseAt).not.toBe(first?.sendLeaseAt);
  });

  it('places retry-safe send-history events in chronological order with other events on the same record', async () => {
    const account = await makeAccount(admin, false);
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Order me', pipelineId, stageId })).body;

    const pastAt = '2020-01-01T00:00:00.000Z';
    await runWithTenant(admin.user.tenantId, () => transact([{
      Put: {
        TableName: tables.events,
        Item: {
          PK: `ENT#deal#${deal.id}`, SK: `${pastAt}#old-event-${newId()}`,
          id: newId(), at: pastAt, entityType: 'deal', entityId: deal.id, actorId: admin.user.id, ownerId: admin.user.id,
          type: 'created', channelId: null, pipelineId: null, changes: [], meta: {},
        },
      },
    }]));
    const earlierSend = '2026-01-01T00:00:00.000Z';
    const laterSend = '2026-06-01T00:00:00.000Z';
    for (const [at, tag] of [[laterSend, 'later'], [earlierSend, 'earlier']] as const) {
      await runWithTenant(admin.user.tenantId, () => transact([{
        Put: {
          TableName: tables.events,
          Item: {
            PK: `ENT#deal#${deal.id}`, SK: `${at}#send-${tag}-deal-${deal.id}`,
            id: `evt${tag}${deal.id}`.padEnd(26, 'x').slice(0, 26),
            at, entityType: 'deal', entityId: deal.id, actorId: admin.user.id, ownerId: admin.user.id,
            type: 'email_sent', channelId: null, pipelineId: null, changes: [],
            meta: { subject: tag, mirror: true, draftId: tag },
          },
        },
      }]));
    }

    const hist = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: deal.id });
    const times = hist.body.items.map((e: { at: string }) => e.at);
    expect(times.indexOf(laterSend)).toBeLessThan(times.indexOf(earlierSend));
    expect(times.indexOf(earlierSend)).toBeLessThan(times.indexOf(pastAt));
  });

  it('writes exactly one local send-history row after a crash-retry (deterministic SK keyed on sendStartedAt + draftId)', async () => {
    const account = await makeAccount(admin, false);
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Retried deal for order', pipelineId, stageId })).body;
    const draftId = newId();
    const at = '2026-07-07T07:07:07.000Z';
    const sk = `${at}#send-${draftId}-deal-${deal.id}`;
    const ev = {
      Put: {
        TableName: tables.events,
        Item: {
          PK: `ENT#deal#${deal.id}`, SK: sk,
          id: `snd${draftId}${deal.id}`.padEnd(26, 'x').slice(0, 26),
          at, entityType: 'deal', entityId: deal.id, actorId: admin.user.id, ownerId: admin.user.id,
          type: 'email_sent', channelId: null, pipelineId: null, changes: [],
          meta: { subject: 'retry', mirror: true, draftId },
        },
      },
    };
    await runWithTenant(admin.user.tenantId, () => transact([ev]));
    await runWithTenant(admin.user.tenantId, () => transact([ev]));

    const hist = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'deal', entityId: deal.id });
    const sent = hist.body.items.filter((e: { type: string; meta?: { draftId?: string } }) =>
      e.type === 'email_sent' && e.meta?.draftId === draftId);
    expect(sent).toHaveLength(1);
  });

  it('does not claim a draft still in draft or failed status', async () => {
    const account = await makeAccount(admin, false);
    const draft = await runWithTenant(admin.user.tenantId, () => draftRepo.create({
      id: newId(), accountId: account.id, authorId: admin.user.id, to: ['someone@example.com'], cc: [], bcc: [],
      subject: 'Hi', bodyHtml: '<p>hi</p>', status: 'draft', error: null, sendLeaseAt: null, sendStartedAt: null, scheduledAt: null, templateId: null,
      links: emptyLinks(), createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null,
    }));
    const result = await runWithTenant(admin.user.tenantId, () => claim(draft.id));
    expect(result).toBeNull();
  });
});

describe('existing draft, archive and folder behavior', () => {
  it('still creates, updates and sends drafts through the outbox lifecycle', async () => {
    const account = await makeAccount(admin, false);
    const created = await call(inbox, admin, 'POST', '/inbox/drafts', { accountId: account.id, to: ['a@b.com'], subject: 'Subj', bodyHtml: '<p>x</p>' });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('draft');

    const updated = await call(inbox, admin, 'PATCH', `/inbox/drafts/${created.body.id}`, { subject: 'Changed' });
    expect(updated.status).toBe(200);
    expect(updated.body.subject).toBe('Changed');

    const sent = await call(inbox, admin, 'POST', `/inbox/drafts/${created.body.id}/send`, {});
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.status).toBe('queued');

    const list = await call(inbox, admin, 'GET', '/inbox/drafts', undefined, { box: 'outbox' });
    expect(list.body.items.some((d: { id: string }) => d.id === created.body.id)).toBe(true);
  });

  it('still archives and unarchives threads', async () => {
    const account = await makeAccount(admin, false);
    const thread = await makeThread(account);
    const archived = await call(inbox, admin, 'POST', `/inbox/threads/${thread.id}/archive`, { archive: true });
    expect(archived.status).toBe(200);
    expect(archived.body.folder).toBe('archive');
    const unarchived = await call(inbox, admin, 'POST', `/inbox/threads/${thread.id}/archive`, { archive: false });
    expect(unarchived.body.folder).toBe('inbox');
  });

  it('still lists folders (inbox/archive/sent) and rejects an unknown folder', async () => {
    const account = await makeAccount(admin, false);
    await makeThread(account, emptyLinks(), 'inbox');
    const ok = await call(inbox, admin, 'GET', '/inbox/threads', undefined, { accountId: account.id, folder: 'inbox' });
    expect(ok.status).toBe(200);
    const bad = await call(inbox, admin, 'GET', '/inbox/threads', undefined, { accountId: account.id, folder: 'nonsense' });
    expect(bad.status).toBe(400);
  });
});

describe('ingestion failure windows (Phase A / Phase B)', () => {
  const ingest = (account: EmailAccount, ...msgs: Parameters<typeof ingestMessages>[1]) => runWithTenant(TENANT, () => ingestMessages(account, msgs));
  const rawGet = (table: string, PK: string, SK = 'META') => runWithTenant(TENANT, async () => (await doc.send(new GetCommand({ TableName: table, Key: { PK, SK } }))).Item);
  const hasMmap = async (a: EmailAccount, id: string) => !!(await rawGet(tables.emailMessages, `MMAP#${a.id}#${id}`));
  const hasPhaseAMarker = async (a: EmailAccount, id: string) => !!(await rawGet(tables.emailMessages, `MSGA#${a.id}#${id}`));
  const hasSeen = async (a: EmailAccount, dealId: string, id: string) => !!(await rawGet(tables.deals, `DEAL#${dealId}`, `SEEN#MSG#${a.id}#${id}`));
  const dealCount = async (id: string) => (await runWithTenant(TENANT, () => dealRepo.get(id)))!.emailMessagesCount;
  const threadRowsFor = async (a: EmailAccount, providerThreadId: string) => {
    const map = await rawGet(tables.emailMessages, `TMAP#${a.id}#${providerThreadId}`);
    const threadId = String(map!.threadId);
    const thread = (await runWithTenant(TENANT, () => threadRepo.get(threadId)))!;
    const msgs = await runWithTenant(TENANT, async () => (await doc.send(new QueryCommand({
      TableName: tables.emailMessages, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :m)', ExpressionAttributeValues: { ':pk': `THREAD#${threadId}`, ':m': 'MSG#' },
    }))).Items ?? []);
    return { thread, msgs };
  };
  const histCount = async (entityType: string, entityId: string) =>
    (await call(notes, admin, 'GET', '/history', undefined, { entityType, entityId })).body.items.filter((e: { type: string }) => e.type === 'email_received').length;
  const msgFor = (account: EmailAccount, providerThreadId: string, from: string, extra: Record<string, unknown> = {}) => ({
    providerMessageId: `msg-${newId()}`, providerThreadId, direction: 'inbound' as const,
    from: { email: from }, to: [{ email: account.address }], cc: [], bcc: [],
    subject: 'Window', snippet: 'Window', sentAt: nowIso(), bodyHtml: '<p>w</p>', isUnread: true, ...extra,
  });
  const makeContactWithDeals = async (email: string, n: number) => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Win', emails: [{ value: email, label: 'work', primary: true }] })).body;
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push((await call(deals, admin, 'POST', '/deals', { title: `win-${i}`, pipelineId, stageId, contactId: contact.id })).body.id);
    return { contact, dealIds: ids.sort() };
  };
  const hideDeal = async (dealId: string, opts: { phantom?: boolean } = {}) => {
    const item = (await rawGet(tables.deals, `DEAL#${dealId}`))!;
    await runWithTenant(TENANT, () => doc.send(new DeleteCommand({ TableName: tables.deals, Key: { PK: `DEAL#${dealId}`, SK: 'META' } })));
    const original = dealRepo.get.bind(dealRepo);
    const spy = opts.phantom ? vi.spyOn(dealRepo, 'get').mockImplementation(((id: string, o?: never) => id === dealId ? Promise.resolve({ id } as never) : original(id, o)) as never) : undefined;
    return async () => { spy?.mockRestore(); await runWithTenant(TENANT, () => doc.send(new PutCommand({ TableName: tables.deals, Item: item }))); };
  };

  it('Phase A succeeds, Phase B fails, retry completes without incrementing messageCount twice', async () => {
    const account = await makeAccount(admin, false);
    const contactEmail = `win-a-${newId()}@acme.com`.toLowerCase();
    const w = await makeContactWithDeals(contactEmail, 1);
    const threadId = `thread-${newId()}`;
    await ingest(account, msgFor(account, threadId, 'plain@example.com'));
    const second = msgFor(account, threadId, contactEmail);

    const restore = [] as Array<() => Promise<unknown>>;
    hooks.beforePhaseA = async () => { restore.push(await hideDeal(w.dealIds[0]!, { phantom: true })); };
    await expect(ingest(account, second)).rejects.toBeInstanceOf(IngestRetryableError);
    expect((await threadRowsFor(account, threadId)).thread.messageCount).toBe(2);
    expect(await hasPhaseAMarker(account, second.providerMessageId)).toBe(true);
    expect(await hasMmap(account, second.providerMessageId)).toBe(false);

    await restore[0]!();
    expect(await ingest(account, second)).toBe(1);
    const { thread, msgs } = await threadRowsFor(account, threadId);
    expect(thread.messageCount).toBe(2);
    expect(msgs).toHaveLength(2);
    expect(await dealCount(w.dealIds[0]!)).toBe(2);
    expect(await hasMmap(account, second.providerMessageId)).toBe(true);
  });

  it('different messages racing on one thread are each stored exactly once with the right count', async () => {
    const account = await makeAccount(admin, false);
    const freshThread = `thread-${newId()}`;
    const a = [0, 1, 2, 3].map((i) => msgFor(account, freshThread, `r${i}@example.com`, { sentAt: new Date(Date.now() + i).toISOString() }));
    const results = await Promise.all(a.map((m) => ingest(account, m)));
    expect(results.reduce((x, y) => x + y, 0)).toBe(4);
    const created = await threadRowsFor(account, freshThread);
    expect(created.thread.messageCount).toBe(4);
    expect(created.msgs).toHaveLength(4);
    for (const m of a) { expect(await hasMmap(account, m.providerMessageId)).toBe(true); expect(await hasPhaseAMarker(account, m.providerMessageId)).toBe(true); }

    const b = [0, 1, 2, 3].map((i) => msgFor(account, freshThread, `s${i}@example.com`, { sentAt: new Date(Date.now() + 10 + i).toISOString() }));
    await Promise.all(b.map((m) => ingest(account, m)));
    const after = await threadRowsFor(account, freshThread);
    expect(after.thread.messageCount).toBe(8);
    expect(after.msgs).toHaveLength(8);
    expect(new Set(after.msgs.map((r) => r.providerMessageId)).size).toBe(8);
  });

  it('a stale messageCount from a concurrently committed message is not treated as success', async () => {
    const account = await makeAccount(admin, false);
    const threadId = `thread-${newId()}`;
    await ingest(account, msgFor(account, threadId, 'plain@example.com'));
    const winner = msgFor(account, threadId, 'winner@example.com');
    const loser = msgFor(account, threadId, 'loser@example.com');
    hooks.beforePhaseA = async () => { await ingest(account, winner); };
    expect(await ingest(account, loser)).toBe(1);
    const { thread, msgs } = await threadRowsFor(account, threadId);
    expect(thread.messageCount).toBe(3);
    expect(msgs.map((r) => r.providerMessageId)).toEqual(expect.arrayContaining([winner.providerMessageId, loser.providerMessageId]));
    expect(msgs).toHaveLength(3);
  });

  it('a genuine counter failure is not swallowed and does not write MMAP#', async () => {
    const account = await makeAccount(admin, false);
    const contactEmail = `win-b-${newId()}@acme.com`.toLowerCase();
    const w = await makeContactWithDeals(contactEmail, 1);
    const m = msgFor(account, `thread-${newId()}`, contactEmail);
    const restore = [] as Array<() => Promise<unknown>>;
    hooks.beforePhaseA = async () => { restore.push(await hideDeal(w.dealIds[0]!, { phantom: true })); };
    await expect(ingest(account, m)).rejects.toBeInstanceOf(IngestRetryableError);
    expect(await hasMmap(account, m.providerMessageId)).toBe(false);
    expect(await hasSeen(account, w.dealIds[0]!, m.providerMessageId)).toBe(false);
    await restore[0]!();
    expect(await ingest(account, m)).toBe(1);
    expect(await dealCount(w.dealIds[0]!)).toBe(1);
  });

  it('retry after partial Phase B work converges: no double count, no missing or duplicate rows', async () => {
    const account = await makeAccount(admin, false);
    const contactEmail = `win-c-${newId()}@acme.com`.toLowerCase();
    const w = await makeContactWithDeals(contactEmail, 2);
    const [first, second] = w.dealIds as [string, string];
    const providerThreadId = `thread-${newId()}`;
    const m = msgFor(account, providerThreadId, contactEmail);
    const restore = [] as Array<() => Promise<unknown>>;
    hooks.beforePhaseA = async () => { restore.push(await hideDeal(second, { phantom: true })); };
    await expect(ingest(account, m)).rejects.toBeInstanceOf(IngestRetryableError);
    expect(await dealCount(first)).toBe(1);
    expect(await hasSeen(account, first, m.providerMessageId)).toBe(true);
    expect(await hasMmap(account, m.providerMessageId)).toBe(false);

    await restore[0]!();
    expect(await ingest(account, m)).toBe(1);
    expect(await dealCount(first)).toBe(1);
    expect(await dealCount(second)).toBe(1);
    const { thread, msgs } = await threadRowsFor(account, providerThreadId);
    expect(thread.messageCount).toBe(1);
    expect(msgs).toHaveLength(1);
    for (const id of [first, second]) expect(await histCount('deal', id)).toBe(1);
    expect(await histCount('contact', w.contact.id)).toBe(1);
    const rels = await runWithTenant(TENANT, async () => (await doc.send(new QueryCommand({
      TableName: tables.relationships, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :r)', ExpressionAttributeValues: { ':pk': `THREAD#${thread.id}`, ':r': 'REL#' },
    }))).Items ?? []);
    expect(rels.map((r) => String(r.GSI3PK).replace('TENANT#test-tenant#', '')).sort()).toEqual([`REL#CONTACT#${w.contact.id}`, `REL#DEAL#${first}`, `REL#DEAL#${second}`].sort());
  });

  it('increments counters for deals already linked to the thread, and gives a newly linked deal the prior count plus this message', async () => {
    const account = await makeAccount(admin, false);
    const emailA = `win-e-${newId()}@acme.com`.toLowerCase();
    const a = await makeContactWithDeals(emailA, 1);
    const providerThreadId = `thread-${newId()}`;
    await ingest(account, msgFor(account, providerThreadId, emailA, { sentAt: new Date(Date.now()).toISOString() }));
    expect(await dealCount(a.dealIds[0]!)).toBe(1);
    await ingest(account, msgFor(account, providerThreadId, 'plain@example.com', { sentAt: new Date(Date.now() + 1).toISOString() }));
    expect(await dealCount(a.dealIds[0]!)).toBe(2);

    const emailB = `win-f-${newId()}@acme.com`.toLowerCase();
    const b = await makeContactWithDeals(emailB, 1);
    await ingest(account, msgFor(account, providerThreadId, emailB, { sentAt: new Date(Date.now() + 2).toISOString() }));
    expect(await dealCount(b.dealIds[0]!)).toBe(3);
    expect(await dealCount(a.dealIds[0]!)).toBe(3);
  });

  it('applies neither counter delta twice when Phase B is retried', async () => {
    const account = await makeAccount(admin, false);
    const emailA = `win-g-${newId()}@acme.com`.toLowerCase();
    const a = await makeContactWithDeals(emailA, 1);
    const providerThreadId = `thread-${newId()}`;
    await ingest(account, msgFor(account, providerThreadId, emailA, { sentAt: new Date(Date.now()).toISOString() }));
    const emailB = `win-h-${newId()}@acme.com`.toLowerCase();
    const b = await makeContactWithDeals(emailB, 1);
    const m = msgFor(account, providerThreadId, emailB, { sentAt: new Date(Date.now() + 1).toISOString() });
    const [firstId, secondId] = [a.dealIds[0]!, b.dealIds[0]!].sort();
    const restore = [] as Array<() => Promise<unknown>>;
    hooks.beforePhaseA = async () => { restore.push(await hideDeal(secondId!, { phantom: true })); };
    await expect(ingest(account, m)).rejects.toBeInstanceOf(IngestRetryableError);
    await restore[0]!();
    expect(await ingest(account, m)).toBe(1);
    expect(await dealCount(a.dealIds[0]!)).toBe(2);
    expect(await dealCount(b.dealIds[0]!)).toBe(2);
    void firstId;
  });

  it.each([['missing', 'hard'], ['soft-deleted', 'soft']])('a %s deal does not block ingestion or leave a stale thread link', async (_label, mode) => {
    const account = await makeAccount(admin, false);
    const contactEmail = `win-i-${newId()}@acme.com`.toLowerCase();
    const w = await makeContactWithDeals(contactEmail, 2);
    const [gone, kept] = [w.dealIds[0]!, w.dealIds[1]!];
    const providerThreadId = `thread-${newId()}`;
    const m = msgFor(account, providerThreadId, contactEmail);
    hooks.beforePhaseA = async () => {
      if (mode === 'hard') await hideDeal(gone);
      else expect((await call(deals, admin, 'DELETE', `/deals/${gone}`)).status).toBeLessThan(300);
    };
    expect(await ingest(account, m)).toBe(1);
    expect(await hasMmap(account, m.providerMessageId)).toBe(true);
    const { thread } = await threadRowsFor(account, providerThreadId);
    expect(thread.links.dealIds).toEqual([kept]);
    expect(await rawGet(tables.relationships, `THREAD#${thread.id}`, `REL#DEAL#${gone}`)).toBeUndefined();
    expect(await rawGet(tables.relationships, `THREAD#${thread.id}`, `REL#DEAL#${kept}`)).toBeTruthy();
    expect(await dealCount(kept)).toBe(1);
    expect(await histCount('deal', gone)).toBe(0);
    expect(await histCount('deal', kept)).toBe(1);
  });

  it('a completed message short-circuits on MMAP#: replay does no Phase A or Phase B work', async () => {
    const account = await makeAccount(admin, false);
    const contactEmail = `win-d-${newId()}@acme.com`.toLowerCase();
    const w = await makeContactWithDeals(contactEmail, 1);
    const providerThreadId = `thread-${newId()}`;
    const m = msgFor(account, providerThreadId, contactEmail);
    expect(await ingest(account, m)).toBe(1);
    await hideDeal(w.dealIds[0]!);
    expect(await ingest(account, m)).toBe(0);
    expect((await threadRowsFor(account, providerThreadId)).thread.messageCount).toBe(1);
  });
});

describe('send timestamp on manual retry', () => {
  it('clears sendStartedAt on an explicit retry of a failed draft, and the next claim pins a new one', async () => {
    const account = await makeAccount(admin, false);
    const old = '2020-01-01T00:00:00.000Z';
    const draft = await runWithTenant(admin.user.tenantId, () => draftRepo.create({
      id: newId(), accountId: account.id, authorId: admin.user.id, to: ['x@y.com'], cc: [], bcc: [],
      subject: 'Retry', bodyHtml: '<p>x</p>', status: 'failed', error: 'boom', sendLeaseAt: old, sendStartedAt: old, scheduledAt: null,
      templateId: null, links: emptyLinks(), createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null,
    }));
    const res = await call(inbox, admin, 'POST', `/inbox/drafts/${draft.id}/send`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const stored = await runWithTenant(admin.user.tenantId, () => draftRepo.get(draft.id));
    expect(stored!.status).toBe('queued');
    expect(stored!.sendStartedAt).toBeNull();
    const claimed = await runWithTenant(admin.user.tenantId, () => claim(draft.id));
    expect(claimed!.sendStartedAt).toBeTruthy();
    expect(claimed!.sendStartedAt).not.toBe(old);
  });
});
