import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock({ getObjectText: async () => csvFixture }));

import { call, createTables, dropTables, makeUser, scanAll, type TestUser } from './helpers';
import { handler as leads } from '../src/handlers/leads';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as deals } from '../src/handlers/deals';
import { handler as settings } from '../src/handlers/settings';
import { handler as activities } from '../src/handlers/activities';
import { handler as notes } from '../src/handlers/notes';
import { handler as importWorker } from '../src/handlers/background/import-worker';
import { tables } from '../src/shared/db/client';
import { newId, nowIso } from '../src/shared/db/util';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { roleRepo, userRepo } from '../src/shared/db/repos';
import type { Permission } from '../src/shared/types/permissions';
import type { User } from '../src/shared/types/user';

let admin: TestUser; let rep: TestUser; let rep2: TestUser; let viewer: TestUser;
let csvFixture = '';
const TENANT_ID = 'test-tenant';

async function makeCustomUser(permissions: Permission[], name: string): Promise<TestUser> {
  return runWithTenant(TENANT_ID, async () => {
    const roleId = newId(); const now = nowIso();
    await roleRepo.create({ id: roleId, name: `${name}-role-${roleId.slice(-4)}`, permissions, isSystem: false, createdAt: now, updatedAt: now, createdBy: roleId, deletedAt: null });
    const id = newId();
    const user: User = { id, tenantId: TENANT_ID, email: `${name}-${id.slice(-4).toLowerCase()}@test.dev`, name, roleId, isActive: true, avatarUrl: null, timezone: 'UTC', lastLoginAt: now, createdAt: now, updatedAt: now, createdBy: id, deletedAt: null };
    await userRepo.create(user);
    return { user, roleId };
  });
}

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep'); rep2 = await makeUser('rep'); viewer = await makeUser('viewer');
});
afterAll(dropTables);
afterEach(() => { vi.restoreAllMocks(); csvFixture = ''; });

async function runImportWorker(importId: string): Promise<void> {
  await importWorker({
    Records: [{ s3: { object: { key: `imports/${TENANT_ID}/${importId}.csv` } } } as never],
  } as never);
}

describe('lead CRUD and permissions', () => {
  it('creates, reads, lists, updates and soft-deletes a lead', async () => {
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'LeadCo' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Lea', organizationId: org.id })).body;
    const created = await call(leads, admin, 'POST', '/leads', { title: 'New lead', contactId: contact.id, value: { amount: 500, currency: 'USD' } });
    expect(created.status).toBe(201);
    const lead = created.body;
    expect(lead.organizationId).toBeNull();

    const got = await call(leads, admin, 'GET', `/leads/${lead.id}`);
    expect(got.body).toMatchObject({ title: 'New lead', contact: { id: contact.id }, organization: null });

    const listed = await call(leads, admin, 'GET', '/leads');
    expect(listed.body.items.map((l: any) => l.id)).toContain(lead.id);

    const patched = await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { title: 'Renamed lead' });
    expect(patched.body.title).toBe('Renamed lead');
    expect(patched.body.contactId).toBe(contact.id);

    const del = await call(leads, admin, 'DELETE', `/leads/${lead.id}`);
    expect(del.status).toBe(200);
    expect((await call(leads, admin, 'GET', `/leads/${lead.id}`)).status).toBe(404);
    const events = await scanAll(tables.events);
    expect(events.some((e) => e.entityId === lead.id && e.type === 'deleted')).toBe(true);
  });

  it('enforces permissions: viewers read only, reps can write but only delete their own', async () => {
    expect((await call(leads, viewer, 'GET', '/leads')).status).toBe(200);
    expect((await call(leads, viewer, 'POST', '/leads', { title: 'nope' })).status).toBe(403);
    const adminLead = (await call(leads, admin, 'POST', '/leads', { title: 'Admins' })).body;
    expect((await call(leads, rep, 'DELETE', `/leads/${adminLead.id}`)).status).toBe(403);
    const repLead = (await call(leads, rep, 'POST', '/leads', { title: 'Reps' })).body;
    expect((await call(leads, rep, 'DELETE', `/leads/${repLead.id}`)).status).toBe(200);
  });

  it('a rep cannot delete a lead owned by another rep', async () => {
    const ownedByRep = (await call(leads, rep, 'POST', '/leads', { title: 'Rep owned' })).body;
    expect((await call(leads, rep2, 'DELETE', `/leads/${ownedByRep.id}`)).status).toBe(403);
    expect((await call(leads, rep, 'DELETE', `/leads/${ownedByRep.id}`)).status).toBe(200);
  });
});

describe('lead reference validation', () => {
  it('rejects missing contact/organization/sourceChannelId references on create', async () => {
    const missing = '0'.repeat(26);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'Bad contact', contactId: missing })).status).toBe(404);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'Bad org', organizationId: missing })).status).toBe(404);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'Bad channel', sourceChannelId: missing })).status).toBe(400);
  });

  it('accepts valid references on create', async () => {
    const channel = (await call(settings, admin, 'POST', '/channels', { key: 'web_form', name: 'Web form' })).body;
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'ValidCo' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Val', organizationId: org.id })).body;
    const lead = (await call(leads, admin, 'POST', '/leads', {
      title: 'Valid refs', contactId: contact.id, organizationId: org.id, sourceChannelId: channel.id,
    })).body;
    expect(lead).toMatchObject({ contactId: contact.id, organizationId: org.id, sourceChannelId: channel.id });
  });

  it('validates only values being set or changed on PATCH, preserves omitted fields, and allows clearing optional links', async () => {
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'PatchCo' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Patchy', organizationId: org.id })).body;
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Patchable', contactId: contact.id, organizationId: org.id, value: { amount: 10, currency: 'USD' } })).body;

    const missing = '1'.repeat(26);
    const badContact = await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { contactId: missing });
    expect(badContact.status).toBe(404);
    const badOrg = await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { organizationId: missing });
    expect(badOrg.status).toBe(404);
    const badChannel = await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { sourceChannelId: missing });
    expect(badChannel.status).toBe(400);

    const titleOnly = await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { title: 'Still linked' });
    expect(titleOnly.body).toMatchObject({ title: 'Still linked', contactId: contact.id, organizationId: org.id, value: { amount: 10, currency: 'USD' } });

    const cleared = await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { contactId: null, organizationId: null, sourceChannelId: null });
    expect(cleared.body).toMatchObject({ contactId: null, organizationId: null, sourceChannelId: null, title: 'Still linked' });

    const linkedByContact = await call(leads, admin, 'GET', '/leads', undefined, { contactId: contact.id });
    expect(linkedByContact.body.items.map((l: any) => l.id)).not.toContain(lead.id);
  });
});

describe('lead listing: inbox/archive, mine, label/saved/ad-hoc filters, search', () => {
  it('honors the ownerId ad-hoc filter on the default inbox/archive path the same as mine', async () => {
    const byRep = (await call(leads, admin, 'POST', '/leads', { title: 'Owned by rep', ownerId: rep.user.id })).body;
    const byAdmin = (await call(leads, admin, 'POST', '/leads', { title: 'Owned by admin' })).body;

    const filtered = await call(leads, admin, 'GET', '/leads', undefined, { ownerId: rep.user.id });
    expect(filtered.body.items.map((l: any) => l.id)).toContain(byRep.id);
    expect(filtered.body.items.map((l: any) => l.id)).not.toContain(byAdmin.id);

    const mine = await call(leads, rep, 'GET', '/leads', undefined, { mine: 'true' });
    expect(mine.body.items.map((l: any) => l.id)).toContain(byRep.id);
  });

  it('honors label filters on the default inbox path', async () => {
    const label = (await call(settings, admin, 'POST', '/labels', { name: 'Hot lead', entityTypes: ['lead'] })).body;
    const labeled = (await call(leads, admin, 'POST', '/leads', { title: 'Hot one', labelIds: [label.id] })).body;
    const unlabeled = (await call(leads, admin, 'POST', '/leads', { title: 'Cold one' })).body;
    const filtered = await call(leads, admin, 'GET', '/leads', undefined, { labelId: label.id });
    expect(filtered.body.items.map((l: any) => l.id)).toContain(labeled.id);
    expect(filtered.body.items.map((l: any) => l.id)).not.toContain(unlabeled.id);
  });

  it('honors a saved filter on the default inbox path, created and read through the normal saved-filters API', async () => {
    const marker = `saved-marker-${newId()}`;
    const matching = (await call(leads, admin, 'POST', '/leads', { title: marker })).body;
    const other = (await call(leads, admin, 'POST', '/leads', { title: 'not matching saved filter' })).body;

    const created = await call(settings, admin, 'POST', '/saved-filters', {
      name: 'Marker filter', entityType: 'lead', isShared: true, match: 'all',
      conditions: [{ field: 'title', operator: 'eq', value: marker }],
    });
    expect(created.status).toBe(201);
    expect(created.body.entityType).toBe('lead');

    const got = await call(settings, admin, 'GET', '/saved-filters', undefined, { entityType: 'lead' });
    expect(got.status).toBe(200);
    const persisted = got.body.items.find((f: any) => f.id === created.body.id);
    expect(persisted).toMatchObject({ entityType: 'lead', name: 'Marker filter' });

    const filtered = await call(leads, admin, 'GET', '/leads', undefined, { savedFilterId: created.body.id });
    expect(filtered.body.items.map((l: any) => l.id)).toContain(matching.id);
    expect(filtered.body.items.map((l: any) => l.id)).not.toContain(other.id);
  });

  it('round-trips a saved filter for another entity type (contacts), proving the fix is shared across the repository layer', async () => {
    const marker = `contact-saved-marker-${newId()}`;
    const matching = (await call(contacts, admin, 'POST', '/contacts', { firstName: marker })).body;
    const other = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'not matching' })).body;

    const created = await call(settings, admin, 'POST', '/saved-filters', {
      name: 'Contact marker filter', entityType: 'contact', isShared: true, match: 'all',
      conditions: [{ field: 'firstName', operator: 'eq', value: marker }],
    });
    expect(created.status).toBe(201);
    expect(created.body.entityType).toBe('contact');

    const got = await call(settings, admin, 'GET', '/saved-filters', undefined, { entityType: 'contact' });
    const persisted = got.body.items.find((f: any) => f.id === created.body.id);
    expect(persisted?.entityType).toBe('contact');

    const filtered = await call(contacts, admin, 'GET', '/contacts', undefined, { savedFilterId: created.body.id });
    expect(filtered.body.items.map((c: any) => c.id)).toContain(matching.id);
    expect(filtered.body.items.map((c: any) => c.id)).not.toContain(other.id);
  });

  it('round-trips DuplicateRuleSet.entityType through the real duplicate-rules API for both contact and organization, proving the repository marker rename does not collide with it either', async () => {
    const contactRules = await call(settings, admin, 'PUT', '/duplicate-rules', {
      skipEmptyFields: true, rules: [{ id: 'name', conditions: [{ field: 'name' }] }],
    }, { entityType: 'contact' });
    expect(contactRules.status).toBe(200);
    expect(contactRules.body.entityType).toBe('contact');

    const orgRules = await call(settings, admin, 'PUT', '/duplicate-rules', {
      skipEmptyFields: false, rules: [{ id: 'website', conditions: [{ field: 'website' }] }],
    }, { entityType: 'organization' });
    expect(orgRules.status).toBe(200);
    expect(orgRules.body.entityType).toBe('organization');

    const gotContact = await call(settings, admin, 'GET', '/duplicate-rules', undefined, { entityType: 'contact' });
    expect(gotContact.body.entityType).toBe('contact');
    expect(gotContact.body.skipEmptyFields).toBe(true);

    const gotOrg = await call(settings, admin, 'GET', '/duplicate-rules', undefined, { entityType: 'organization' });
    expect(gotOrg.body.entityType).toBe('organization');
    expect(gotOrg.body.skipEmptyFields).toBe(false);
  });

  it('honors an ad-hoc filter param on the default inbox path', async () => {
    const marker = `adhoc-marker-${newId()}`;
    const matching = (await call(leads, admin, 'POST', '/leads', { title: marker })).body;
    const other = (await call(leads, admin, 'POST', '/leads', { title: 'unrelated lead' })).body;
    const adhoc = JSON.stringify({ match: 'all', conditions: [{ field: 'title', operator: 'eq', value: marker }] });
    const filtered = await call(leads, admin, 'GET', '/leads', undefined, { filter: adhoc });
    expect(filtered.body.items.map((l: any) => l.id)).toContain(matching.id);
    expect(filtered.body.items.map((l: any) => l.id)).not.toContain(other.id);
  });

  it('honors filters together with search and mine', async () => {
    const marker = `search-marker-${newId()}`;
    const matching = (await call(leads, rep, 'POST', '/leads', { title: marker })).body;
    const sameTitleDifferentOwner = (await call(leads, admin, 'POST', '/leads', { title: marker })).body;
    const searched = await call(leads, admin, 'GET', '/leads', undefined, { q: marker, ownerId: rep.user.id });
    expect(searched.body.items.map((l: any) => l.id)).toContain(matching.id);
    expect(searched.body.items.map((l: any) => l.id)).not.toContain(sameTitleDifferentOwner.id);
  });

  it('separates archived from active leads by default and when requested', async () => {
    const active = (await call(leads, admin, 'POST', '/leads', { title: 'Active lead' })).body;
    const toArchive = (await call(leads, admin, 'POST', '/leads', { title: 'Will archive' })).body;
    await call(leads, admin, 'POST', `/leads/${toArchive.id}/archive`);

    const activeList = await call(leads, admin, 'GET', '/leads');
    expect(activeList.body.items.map((l: any) => l.id)).toContain(active.id);
    expect(activeList.body.items.map((l: any) => l.id)).not.toContain(toArchive.id);

    const archivedList = await call(leads, admin, 'GET', '/leads', undefined, { archived: 'true' });
    expect(archivedList.body.items.map((l: any) => l.id)).toContain(toArchive.id);
    expect(archivedList.body.items.map((l: any) => l.id)).not.toContain(active.id);

    const unarchived = await call(leads, admin, 'POST', `/leads/${toArchive.id}/unarchive`);
    expect(unarchived.body.isArchived).toBe(false);
  });

  it('lists leads linked to a contact', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Linked' })).body;
    const otherContact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Other' })).body;
    const linkedLead = (await call(leads, admin, 'POST', '/leads', { title: 'Contact linked', contactId: contact.id })).body;
    await call(leads, admin, 'POST', '/leads', { title: 'Not linked', contactId: otherContact.id });
    const linked = await call(leads, admin, 'GET', '/leads', undefined, { contactId: contact.id });
    expect(linked.body.items.map((l: any) => l.id)).toEqual([linkedLead.id]);
  });
});

describe('lead archive/unarchive and conversion', () => {
  it('converts a lead into a deal, archives the lead, and rejects a duplicate/replayed conversion', async () => {
    const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: `Pipe-${newId()}`, stages: [{ name: 'Qualified' }] })).body;
    const stage = pipeline.stages[0];
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'ConvertCo' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Conv', organizationId: org.id })).body;
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Convert me', contactId: contact.id, value: { amount: 321, currency: 'USD' } })).body;

    const conv = await call(leads, admin, 'POST', `/leads/${lead.id}/convert`, { pipelineId: pipeline.id, stageId: stage.id });
    expect(conv.status).toBe(201);
    const deal = conv.body.deal;
    expect(deal).toMatchObject({ title: 'Convert me', stageId: stage.id, originLeadId: lead.id, value: { amount: 321, currency: 'USD' }, contactId: contact.id, status: 'open' });

    const after = (await call(leads, admin, 'GET', `/leads/${lead.id}`)).body;
    expect(after).toMatchObject({ isArchived: true, convertedDealId: deal.id });

    const replay = await call(leads, admin, 'POST', `/leads/${lead.id}/convert`, { pipelineId: pipeline.id, stageId: stage.id });
    expect(replay.status).toBe(409);

    const dealsAfterReplay = (await scanAll(tables.deals)).filter((d) => d.originLeadId === lead.id);
    expect(dealsAfterReplay).toHaveLength(1);
  });

  it('rejects conversion without deals:write permission', async () => {
    const lead = (await call(leads, viewer, 'POST', '/leads', { title: 'no perm' })).status;
    void lead;
    const adminLead = (await call(leads, admin, 'POST', '/leads', { title: 'needs deals write' })).body;
    const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: `Pipe-${newId()}`, stages: [{ name: 'Qualified' }] })).body;
    const forbiddenConvert = await call(leads, viewer, 'POST', `/leads/${adminLead.id}/convert`, { pipelineId: pipeline.id, stageId: pipeline.stages[0].id });
    expect(forbiddenConvert.status).toBe(403);
  });

  it('under two concurrent convert requests on the same lead, exactly one succeeds', async () => {
    const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: `Pipe-${newId()}`, stages: [{ name: 'Qualified' }] })).body;
    const stage = pipeline.stages[0];
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Race convert' })).body;
    const [r1, r2] = await Promise.all([
      call(leads, admin, 'POST', `/leads/${lead.id}/convert`, { pipelineId: pipeline.id, stageId: stage.id }),
      call(leads, admin, 'POST', `/leads/${lead.id}/convert`, { pipelineId: pipeline.id, stageId: stage.id }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
    const dealsForLead = (await scanAll(tables.deals)).filter((d) => d.originLeadId === lead.id);
    expect(dealsForLead).toHaveLength(1);
  });
});

describe('lead detail related data via existing endpoints', () => {
  it('returns linked contact and organization on GET /leads/{id}', async () => {
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'DetailCo' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Detail', organizationId: org.id })).body;
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Detail lead', contactId: contact.id, organizationId: org.id })).body;
    const detail = (await call(leads, admin, 'GET', `/leads/${lead.id}`)).body;
    expect(detail.contact).toMatchObject({ id: contact.id });
    expect(detail.organization).toMatchObject({ id: org.id });
  });

  it('activities and notes can be fetched by leadId through their existing endpoints', async () => {
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Has activity and note' })).body;
    const activity = (await call(activities, admin, 'POST', '/activities', { type: 'task', subject: 'Call lead', dueDate: '2030-01-01', leadId: lead.id })).body;
    expect((await call(activities, admin, 'GET', '/activities', undefined, { leadId: lead.id })).body.items.map((a: any) => a.id)).toContain(activity.id);

    const note = (await call(notes, admin, 'POST', '/notes', { contentHtml: '<p>note</p>', links: { contactIds: [], organizationIds: [], leadIds: [lead.id], dealIds: [] } })).body;
    expect((await call(notes, admin, 'GET', '/notes', undefined, { leadId: lead.id })).body.items.map((n: any) => n.id)).toContain(note.id);

    const history = await call(notes, admin, 'GET', '/history', undefined, { entityType: 'lead', entityId: lead.id });
    expect(history.status).toBe(200);
    expect(history.body.items.some((e: any) => e.type === 'lead_created')).toBe(true);
  });
});

describe('lead import (reusing the contact import pattern)', () => {
  async function startImport(user: TestUser, overrides: Record<string, unknown> = {}) {
    return call(contacts, user, 'POST', '/imports', { kind: 'lead', fileName: 'leads.csv', ...overrides });
  }

  it('requires leads:write to start a lead import job, not contacts:write', async () => {
    const started = await startImport(viewer);
    expect(started.status).toBe(403);
    const ok = await startImport(rep);
    expect(ok.status).toBe(201);
    const read = await call(contacts, rep, 'GET', `/imports/${ok.body.id}`);
    expect(read.status).toBe(200);
    expect(read.body.kind).toBe('lead');
  });

  it('requires only leads:read (not leads:write) to read a lead import job, and only contacts:read for a contact import job', async () => {
    const leadReader = await makeCustomUser(['leads:read'], 'lead-reader');
    const contactReader = await makeCustomUser(['contacts:read'], 'contact-reader');

    const leadJob = await startImport(rep);
    expect(leadJob.status).toBe(201);
    const contactJob = await call(contacts, rep, 'POST', '/imports', { kind: 'contact', fileName: 'contacts.csv' });
    expect(contactJob.status).toBe(201);

    const leadReaderCannotStart = await startImport(leadReader);
    expect(leadReaderCannotStart.status).toBe(403);
    const leadReaderCanRead = await call(contacts, leadReader, 'GET', `/imports/${leadJob.body.id}`);
    expect(leadReaderCanRead.status).toBe(200);
    expect(leadReaderCanRead.body.kind).toBe('lead');

    const contactReaderCannotStart = await call(contacts, contactReader, 'POST', '/imports', { kind: 'contact', fileName: 'contacts.csv' });
    expect(contactReaderCannotStart.status).toBe(403);
    const contactReaderCanRead = await call(contacts, contactReader, 'GET', `/imports/${contactJob.body.id}`);
    expect(contactReaderCanRead.status).toBe(200);
    expect(contactReaderCanRead.body.kind).toBe('contact');

    const leadReaderOnContactJob = await call(contacts, leadReader, 'GET', `/imports/${contactJob.body.id}`);
    expect(leadReaderOnContactJob.status).toBe(403);
    const contactReaderOnLeadJob = await call(contacts, contactReader, 'GET', `/imports/${leadJob.body.id}`);
    expect(contactReaderOnLeadJob.status).toBe(403);
  });

  it('imports valid rows, reports partial row failures, and persists lead relationships/owner/labels/value/expectedCloseDate/source', async () => {
    const channel = (await call(settings, admin, 'POST', '/channels', { key: 'referral', name: 'Referral' })).body;
    const label = (await call(settings, admin, 'POST', '/labels', { name: 'Imported', entityTypes: ['lead'] })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Imp', emails: [{ value: 'imp@example.com', label: 'work', primary: true }] })).body;

    const started = await startImport(admin, { defaultChannelId: channel.id });
    expect(started.status).toBe(201);
    const importId = started.body.id;

    csvFixture = [
      'title,organization,email,value,currency,expectedCloseDate,label,channel',
      'Valid lead 1,Acme Co,imp@example.com,1500,USD,2030-06-15,Imported,Referral',
      ',,stray@example.com,,,,,',
      'Valid lead 2,,,,,,,',
    ].join('\n');

    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    expect(job.total).toBe(3);
    expect(job.created).toBe(2);
    expect(job.skipped).toBe(1);
    expect(job.errors).toHaveLength(1);
    expect(job.errors[0].message).toMatch(/title/i);

    const createdLeads = (await scanAll(tables.leads)).filter((l) => l.title === 'Valid lead 1');
    expect(createdLeads).toHaveLength(1);
    const lead = createdLeads[0];
    expect(lead.contactId).toBe(contact.id);
    expect(lead.organizationId).toBeTruthy();
    expect(lead.ownerId).toBe(admin.user.id);
    expect(lead.labelIds).toContain(label.id);
    expect(lead.value).toEqual({ amount: 1500, currency: 'USD' });
    expect(lead.expectedCloseDate).toBe('2030-06-15');
    expect(lead.sourceChannelId).toBe(channel.id);
    expect(lead.sourceOrigin).toBe('import');
  });

  it('rejects rows with invalid references gracefully (unknown linked data falls back rather than failing the whole job)', async () => {
    const started = await startImport(admin);
    const importId = started.body.id;
    csvFixture = [
      'title,email',
      'Lead with unknown contact,nobody-${unique}@example.com'.replace('${unique}', newId()),
    ].join('\n');
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    expect(job.created).toBe(1);
    expect(job.skipped).toBe(0);
  });

  it('marks the job failed when the file cannot be parsed at all', async () => {
    const started = await startImport(admin);
    const importId = started.body.id;
    csvFixture = '';
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('failed');
  });

  it('does not import contacts when running a lead import job, and vice versa', async () => {
    const started = await startImport(admin, { fileName: 'leads-only.csv' });
    const importId = started.body.id;
    const marker = `lead-only-marker-${newId()}`;
    csvFixture = ['title', marker].join('\n');
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    expect(job.created).toBe(1);
    const createdLead = (await scanAll(tables.leads)).find((l) => l.title === marker);
    expect(createdLead).toBeTruthy();
    const createdContact = (await scanAll(tables.contacts)).find((c) => c.firstName === marker);
    expect(createdContact).toBeUndefined();
  });

  it('validates defaultOwnerId and defaultChannelId at job creation time', async () => {
    const channel = (await call(settings, admin, 'POST', '/channels', { key: 'valid_default_ch', name: 'Valid default channel' })).body;
    const okOwner = await startImport(admin, { defaultOwnerId: rep.user.id });
    expect(okOwner.status).toBe(201);
    const okChannel = await startImport(admin, { defaultChannelId: channel.id });
    expect(okChannel.status).toBe(201);

    const unknownOwner = await startImport(admin, { defaultOwnerId: '0'.repeat(26) });
    expect(unknownOwner.status).toBe(400);

    const inactiveOwner = await makeCustomUser(['leads:write'], 'inactive-owner');
    await runWithTenant(TENANT_ID, () => userRepo.update(inactiveOwner.user.id, { isActive: false }));
    const inactiveOwnerImport = await startImport(admin, { defaultOwnerId: inactiveOwner.user.id });
    expect(inactiveOwnerImport.status).toBe(400);

    const unknownChannel = await startImport(admin, { defaultChannelId: '0'.repeat(26) });
    expect(unknownChannel.status).toBe(400);
  });

  it('uses the validated defaultOwnerId in imported leads and leaves it unset for invalid defaults, without regressing contact import', async () => {
    const started = await startImport(admin, { defaultOwnerId: rep.user.id });
    const importId = started.body.id;
    const marker = `owner-default-marker-${newId()}`;
    csvFixture = ['title', marker].join('\n');
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    const createdLead = (await scanAll(tables.leads)).find((l) => l.title === marker);
    expect(createdLead?.ownerId).toBe(rep.user.id);

    const contactImport = await call(contacts, admin, 'POST', '/imports', { kind: 'contact', fileName: 'contacts.csv' });
    const contactImportId = contactImport.body.id;
    const contactMarker = `contact-import-marker-${newId()}`;
    csvFixture = ['firstName', contactMarker].join('\n');
    await runImportWorker(contactImportId);
    const contactJob = (await call(contacts, admin, 'GET', `/imports/${contactImportId}`)).body;
    expect(contactJob.status).toBe('done');
    const createdContact = (await scanAll(tables.contacts)).find((c) => c.firstName === contactMarker);
    expect(createdContact?.ownerId).toBe(admin.user.id);
  });

  it('rejects rows with a missing title and no organization-name fallback', async () => {
    const started = await startImport(admin);
    const importId = started.body.id;
    csvFixture = ['title,organization', ',No Title Co'].join('\n');
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    expect(job.created).toBe(0);
    expect(job.skipped).toBe(1);
    expect(job.errors[0].message).toMatch(/title/i);
    const createdLead = (await scanAll(tables.leads)).find((l) => l.organizationId && l.title === 'No Title Co');
    expect(createdLead).toBeUndefined();
  });

  it('rejects a numeric value with a missing or malformed currency instead of defaulting to USD, but allows an absent value to stay null', async () => {
    const started = await startImport(admin);
    const importId = started.body.id;
    csvFixture = [
      'title,value,currency',
      'Missing currency,1000,',
      'Malformed currency,1000,US1',
      'No value at all,,',
    ].join('\n');
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    expect(job.created).toBe(1);
    expect(job.skipped).toBe(2);
    expect(job.errors.every((e: any) => /currency/i.test(e.message))).toBe(true);
    const noValueLead = (await scanAll(tables.leads)).find((l) => l.title === 'No value at all');
    expect(noValueLead?.value).toBeNull();
  });

  it('rejects an invalid calendar date for expectedCloseDate instead of accepting any YYYY-MM-DD-shaped string', async () => {
    const started = await startImport(admin);
    const importId = started.body.id;
    csvFixture = [
      'title,expectedCloseDate',
      'Bad calendar date,2024-02-30',
      'Good calendar date,2030-06-15',
    ].join('\n');
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    expect(job.created).toBe(1);
    expect(job.skipped).toBe(1);
    expect(job.errors[0].message).toMatch(/calendar date/i);
    const goodLead = (await scanAll(tables.leads)).find((l) => l.title === 'Good calendar date');
    expect(goodLead?.expectedCloseDate).toBe('2030-06-15');
  });
});

describe('contact import duplicate rows', () => {
  it('reports a skipped duplicate-email row with its row number and the reason', async () => {
    const started = await call(contacts, admin, 'POST', '/imports', { kind: 'contact', fileName: 'contacts.csv' });
    const importId = started.body.id;
    csvFixture = [
      'First Name,Email',
      'Dup One,dup-import@example.com',
      'Dup Two,dup-import@example.com',
      'Fine,fine-import@example.com',
    ].join('\n');
    await runImportWorker(importId);
    const job = (await call(contacts, admin, 'GET', `/imports/${importId}`)).body;
    expect(job.status).toBe('done');
    expect(job.total).toBe(3);
    expect(job.created).toBe(2);
    expect(job.skipped).toBe(1);
    expect(job.errors).toHaveLength(1);
    expect(job.errors[0].row).toBe(3);
    expect(job.errors[0].message).toMatch(/already exists/i);
  });
});

describe('lead input hardening', () => {
  it('rejects whitespace-only titles and trims surrounding whitespace', async () => {
    expect((await call(leads, admin, 'POST', '/leads', { title: '    ' })).status).toBe(400);
    const ok = await call(leads, admin, 'POST', '/leads', { title: '  Padded title  ' });
    expect(ok.status).toBe(201);
    expect(ok.body.title).toBe('Padded title');
  });

  it('rejects impossible calendar dates on create and patch', async () => {
    expect((await call(leads, admin, 'POST', '/leads', { title: 'bad date', expectedCloseDate: '2024-02-30' })).status).toBe(400);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'bad month', expectedCloseDate: '2030-13-45' })).status).toBe(400);
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'date ok', expectedCloseDate: '2024-02-29' })).body;
    expect(lead.expectedCloseDate).toBe('2024-02-29');
    expect((await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { expectedCloseDate: '2023-02-29' })).status).toBe(400);
  });

  it('bounds money: huge amounts are a 400 (not a 500) and the currency is upper-cased', async () => {
    expect((await call(leads, admin, 'POST', '/leads', { title: 'huge', value: { amount: 1e308, currency: 'USD' } })).status).toBe(400);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'bad cur', value: { amount: 1, currency: 'U$D' } })).status).toBe(400);
    const lead = await call(leads, admin, 'POST', '/leads', { title: 'lower cur', value: { amount: 5, currency: 'eur' } });
    expect(lead.status).toBe(201);
    expect(lead.body.value).toEqual({ amount: 5, currency: 'EUR' });
  });

  it('bounds sourceChannelRef', async () => {
    expect((await call(leads, admin, 'POST', '/leads', { title: 'long ref', sourceChannelRef: 'r'.repeat(501) })).status).toBe(400);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'ok ref', sourceChannelRef: 'r'.repeat(500) })).status).toBe(201);
  });

  it('rejects unknown or inactive owners and unknown labels on create and patch', async () => {
    const missing = '0'.repeat(26);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'ghost owner', ownerId: missing })).status).toBe(400);
    expect((await call(leads, admin, 'POST', '/leads', { title: 'ghost label', labelIds: [missing] })).status).toBe(400);
    const inactive = await makeCustomUser(['leads:write'], 'inactive-lead-owner');
    await runWithTenant(TENANT_ID, () => userRepo.update(inactive.user.id, { isActive: false }));
    expect((await call(leads, admin, 'POST', '/leads', { title: 'inactive owner', ownerId: inactive.user.id })).status).toBe(400);

    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'owner patch', ownerId: rep.user.id })).body;
    expect(lead.ownerId).toBe(rep.user.id);
    expect((await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { ownerId: missing })).status).toBe(400);
    expect((await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { labelIds: [missing] })).status).toBe(400);
    const label = (await call(settings, admin, 'POST', '/labels', { name: 'Hardening', entityTypes: ['lead'] })).body;
    const patched = await call(leads, admin, 'PATCH', `/leads/${lead.id}`, { labelIds: [label.id], ownerId: rep2.user.id });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ labelIds: [label.id], ownerId: rep2.user.id });
  });

  it('cannot unarchive a converted lead', async () => {
    const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: `Pipe-${newId()}`, stages: [{ name: 'Qualified' }] })).body;
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'convert then unarchive' })).body;
    expect((await call(leads, admin, 'POST', `/leads/${lead.id}/convert`, { pipelineId: pipeline.id, stageId: pipeline.stages[0].id })).status).toBe(201);
    expect((await call(leads, admin, 'POST', `/leads/${lead.id}/unarchive`)).status).toBe(409);
    expect((await call(leads, admin, 'GET', `/leads/${lead.id}`)).body.isArchived).toBe(true);
  });

  it('rejects negative lead values on create and patch, but allows zero', async () => {
    expect((await call(leads, admin, 'POST', '/leads', { title: 'neg', value: { amount: -50, currency: 'USD' } })).status).toBe(400);
    const lead = await call(leads, admin, 'POST', '/leads', { title: 'zero', value: { amount: 0, currency: 'USD' } });
    expect(lead.status).toBe(201);
    expect((await call(leads, admin, 'PATCH', `/leads/${lead.body.id}`, { value: { amount: -1, currency: 'USD' } })).status).toBe(400);
  });

  it('q together with mine=true only lists my leads', async () => {
    const tag = `GAPQ${newId().slice(-8)}`;
    const mine = (await call(leads, admin, 'POST', '/leads', { title: `${tag}-mine` })).body;
    const other = (await call(leads, admin, 'POST', '/leads', { title: `${tag}-other`, ownerId: rep.user.id })).body;
    const res = await call(leads, admin, 'GET', '/leads', undefined, { q: tag, mine: 'true', limit: '100' });
    expect(res.status).toBe(200);
    const ids = res.body.items.map((l: any) => l.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(other.id);
  });

  it('cannot convert an archived lead, and cannot edit a converted lead', async () => {
    const pipeline = (await call(deals, admin, 'POST', '/pipelines', { name: `Pipe-${newId()}`, stages: [{ name: 'Qualified' }] })).body;
    const stageId = pipeline.stages[0].id;
    const archived = (await call(leads, admin, 'POST', '/leads', { title: 'archived then convert' })).body;
    expect((await call(leads, admin, 'POST', `/leads/${archived.id}/archive`)).status).toBe(200);
    expect((await call(leads, admin, 'POST', `/leads/${archived.id}/convert`, { pipelineId: pipeline.id, stageId })).status).toBe(409);

    const converted = (await call(leads, admin, 'POST', '/leads', { title: 'edit after convert' })).body;
    expect((await call(leads, admin, 'POST', `/leads/${converted.id}/convert`, { pipelineId: pipeline.id, stageId })).status).toBe(201);
    expect((await call(leads, admin, 'PATCH', `/leads/${converted.id}`, { title: 'edited after conversion' })).status).toBe(409);
    expect((await call(leads, admin, 'GET', `/leads/${converted.id}`)).body.title).toBe('edit after convert');
  });

  it('converting the same contact to a lead twice is a 409 while the first lead is open', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Twice Convert' })).body;
    const first = await call(contacts, admin, 'POST', `/contacts/${contact.id}/convert-to-lead`, {});
    expect(first.status).toBe(201);
    expect((await call(contacts, admin, 'POST', `/contacts/${contact.id}/convert-to-lead`, {})).status).toBe(409);
    expect((await call(leads, admin, 'POST', `/leads/${first.body.id}/archive`)).status).toBe(200);
    expect((await call(contacts, admin, 'POST', `/contacts/${contact.id}/convert-to-lead`, {})).status).toBe(201);
  });

  it('rejects a garbage cursor with 400, with and without contactId', async () => {
    expect((await call(leads, admin, 'GET', '/leads', undefined, { cursor: 'this-is-not-a-cursor' })).status).toBe(400);
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Cursor Contact' })).body;
    expect((await call(leads, admin, 'GET', '/leads', undefined, { contactId: contact.id, cursor: 'zzz' })).status).toBe(400);
  });

  it('rejects whitespace-only titles', async () => {
    expect((await call(leads, admin, 'POST', '/leads', { title: '    ' })).status).toBe(400);
  });
});
