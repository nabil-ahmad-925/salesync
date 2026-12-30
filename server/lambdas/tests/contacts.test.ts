import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as contacts } from '../src/handlers/contacts';
import { previewDuplicates, validateDuplicateRules } from '../src/shared/domain/duplicates';
import type { DuplicateRule } from '../src/shared/types/duplicate-rules';
import { runWithTenant } from '../src/shared/db/tenant-context';

let admin: TestUser;
let rep: TestUser;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin');
  rep = await makeUser('rep');
});

afterAll(dropTables);

describe('contacts and organizations', () => {
  it('normalizes contact points and enforces email uniqueness on create and update', async () => {
    const created = await call(contacts, admin, 'POST', '/contacts', {
      firstName: ' Ada ',
      lastName: 'Lovelace',
      emails: [
        { value: ' ADA@Example.com ', label: 'work', primary: false },
        { value: 'ada@example.com', label: 'home', primary: true },
      ],
      phones: [
        { value: ' 555-0100 ', label: 'work', primary: false },
        { value: '555-0100', label: 'mobile', primary: false },
      ],
    });

    expect(created.status).toBe(201);
    expect(created.body.name).toBe('Ada Lovelace');
    expect(created.body.emails).toEqual([{ value: 'ada@example.com', label: 'work', primary: true }]);
    expect(created.body.phones).toEqual([{ value: '555-0100', label: 'work', primary: true }]);

    const other = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Grace' })).body;
    expect((await call(contacts, admin, 'PATCH', `/contacts/${other.id}`, {
      emails: [{ value: 'ADA@example.com', label: 'work', primary: true }],
    })).status).toBe(409);
    expect((await call(contacts, admin, 'GET', `/contacts/${other.id}`)).body.emails).toEqual([]);
    expect((await call(contacts, rep, 'POST', '/contacts', {
      firstName: 'Duplicate',
      emails: [{ value: 'ada@example.com', label: 'work', primary: true }],
    })).status).toBe(409);
  });

  it('rejects malformed input and missing organizations without creating partial records', async () => {
    const before = (await call(contacts, admin, 'GET', '/contacts')).body.items.length;
    const malformed = await call(contacts, admin, 'POST', '/contacts', { firstName: '' });
    expect(malformed.status).toBe(400);

    const missingOrganizationId = '0'.repeat(26);
    const missingOrganization = await call(contacts, admin, 'POST', '/contacts', {
      firstName: 'No organization',
      organizationId: missingOrganizationId,
    });
    expect(missingOrganization.status).toBe(404);
    expect((await call(contacts, admin, 'GET', '/contacts')).body.items).toHaveLength(before);
  });

  it('moves a contact between organizations and preserves counts after an invalid move', async () => {
    const first = (await call(contacts, admin, 'POST', '/organizations', { name: 'First Org' })).body;
    const second = (await call(contacts, admin, 'POST', '/organizations', { name: 'Second Org' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Linked', organizationId: first.id })).body;

    expect((await call(contacts, admin, 'GET', `/organizations/${first.id}`)).body.contactsCount).toBe(1);
    expect((await call(contacts, admin, 'PATCH', `/contacts/${contact.id}`, { organizationId: second.id })).status).toBe(200);
    expect((await call(contacts, admin, 'GET', `/organizations/${first.id}`)).body.contactsCount).toBe(0);
    expect((await call(contacts, admin, 'GET', `/organizations/${second.id}`)).body.contactsCount).toBe(1);

    const missingOrganizationId = '1'.repeat(26);
    expect((await call(contacts, admin, 'PATCH', `/contacts/${contact.id}`, { organizationId: missingOrganizationId })).status).toBe(404);
    expect((await call(contacts, admin, 'GET', `/contacts/${contact.id}`)).body.organizationId).toBe(second.id);
    expect((await call(contacts, admin, 'GET', `/organizations/${second.id}`)).body.contactsCount).toBe(1);
  });

  it('answers 400 for a malformed id and 404 for a well-formed id that does not exist', async () => {
    const missing = '1'.repeat(26);
    for (const path of ['/organizations/abc', '/contacts/abc']) {
      expect((await call(contacts, admin, 'GET', path)).status).toBe(400);
      expect((await call(contacts, admin, 'PATCH', path, { role: 'x' })).status).toBe(400);
      expect((await call(contacts, admin, 'DELETE', path)).status).toBe(400);
    }
    expect((await call(contacts, admin, 'POST', '/contacts/abc/convert-to-lead', {})).status).toBe(400);
    for (const path of [`/organizations/${missing}`, `/contacts/${missing}`]) {
      expect((await call(contacts, admin, 'GET', path)).status).toBe(404);
    }
  });

  it('detaches contacts from an organization when it is deleted', async () => {
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'Doomed Org' })).body;
    const first = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Detach One', organizationId: org.id })).body;
    const second = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Detach Two', organizationId: org.id })).body;
    const elsewhere = (await call(contacts, admin, 'POST', '/organizations', { name: 'Safe Org' })).body;
    const bystander = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Bystander', organizationId: elsewhere.id })).body;

    expect((await call(contacts, admin, 'DELETE', `/organizations/${org.id}`)).status).toBe(200);

    for (const id of [first.id, second.id]) {
      const after = (await call(contacts, admin, 'GET', `/contacts/${id}`)).body;
      expect(after.organizationId).toBeNull();
      expect(after.organization).toBeNull();
    }
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).status).toBe(404);
    expect((await call(contacts, admin, 'GET', `/contacts/${bystander.id}`)).body.organizationId).toBe(elsewhere.id);
    expect((await call(contacts, admin, 'GET', `/organizations/${elsewhere.id}`)).body.contactsCount).toBe(1);
  });

  it('applies admin-configured duplicate rules and validates selected fields', async () => {
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'Match Org' })).body;
    await call(contacts, admin, 'POST', '/contacts', { firstName: 'Same', lastName: 'Person', organizationId: org.id });
    await call(contacts, admin, 'POST', '/contacts', { firstName: 'Same', lastName: 'Person', organizationId: org.id });
    await call(contacts, admin, 'POST', '/contacts', { firstName: 'Empty org' });
    await call(contacts, admin, 'POST', '/contacts', { firstName: 'Empty org' });

    const rules: DuplicateRule[] = [{ id: 'name-org', conditions: [{ field: 'name' }, { field: 'organizationId' }] }];
    expect(() => validateDuplicateRules('contact', [{ id: 'bad', conditions: [{ field: 'notAContactField' }] }])).toThrow();
    expect(() => validateDuplicateRules('contact', [{ id: 'repeat', conditions: [{ field: 'name' }, { field: 'name' }] }])).toThrow();

    const skipped = await runWithTenant(admin.user.tenantId, () => previewDuplicates('contact', { rules, skipEmptyFields: true }));
    expect(skipped.groups).toHaveLength(1);
    expect(skipped.groups[0]?.matchedRuleIds).toEqual(['name-org']);
    const included = await runWithTenant(admin.user.tenantId, () => previewDuplicates('contact', { rules, skipEmptyFields: false }));
    expect(included.groups.some((group) => group.items.filter((item) => item.name === 'Empty org').length === 2)).toBe(true);
  });
});
