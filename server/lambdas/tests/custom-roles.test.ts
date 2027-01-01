import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { AdminCreateUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as users } from '../src/handlers/users';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as deals } from '../src/handlers/deals';
import { handler as notes } from '../src/handlers/notes';
import { handler as settings } from '../src/handlers/settings';
import { newId, nowIso } from '../src/shared/db/util';
import { roleRepo } from '../src/shared/db/repos';
import { runWithTenant } from '../src/shared/db/tenant-context';

const cognito = mockClient(CognitoIdentityProviderClient);
let admin: TestUser;

const roleWith = async (name: string, permissions: string[]) => (await call(users, admin, 'POST', '/roles', { name, permissions })).body;
const memberWith = async (name: string, permissions: string[]): Promise<TestUser> => {
  const member = await makeUser('viewer');
  const role = await roleWith(name, permissions);
  expect((await call(users, admin, 'PUT', `/users/${member.user.id}/role`, { roleId: role.id })).status).toBe(200);
  return { ...member, roleId: role.id };
};

beforeAll(async () => {
  process.env.USER_POOL_ID = 'pool';
  await createTables();
  admin = await makeUser('admin');
  cognito.on(AdminCreateUserCommand).callsFake(async (i) => ({ User: { Attributes: [{ Name: 'sub', Value: newId() }, { Name: 'email', Value: i.Username }] } }));
});
afterAll(dropTables);

describe('custom roles', () => {
  it('shows the history only of kinds of records the role can read', async () => {
    const person = await memberWith('People and projects', ['contacts:read', 'projects:read']);
    const history = async (entityType: string) => (await call(notes, person, 'GET', '/history', undefined, { entityType, entityId: newId() })).status;
    for (const open of ['contact', 'project', 'project_task']) expect(await history(open)).toBe(200);
    for (const closed of ['organization', 'lead', 'deal', 'activity', 'canvas', 'canvas_folder', 'anything_else', 'constructor']) expect(await history(closed)).toBe(403);
  });

  it('allows only the ticked operations', async () => {
    const person = await memberWith('Data entry', ['contacts:read', 'contacts:create']);
    const made = await call(contacts, person, 'POST', '/contacts', { firstName: 'Allowed' });
    expect(made.status).toBe(201);
    expect((await call(contacts, person, 'GET', '/contacts')).status).toBe(200);
    expect((await call(contacts, person, 'PATCH', `/contacts/${made.body.id}`, { firstName: 'Changed' })).status).toBe(403);
    expect((await call(contacts, person, 'DELETE', `/contacts/${made.body.id}`)).status).toBe(403);
    expect((await call(contacts, person, 'GET', '/organizations')).status).toBe(403);
    expect((await call(deals, person, 'GET', '/deals')).status).toBe(403);
    expect((await call(settings, person, 'POST', '/labels', { name: 'x', color: '#000000' })).status).toBe(403);
    expect((await call(users, person, 'GET', '/users')).status).toBe(403);
  });

  it('keeps search to the record types the role can read', async () => {
    await call(contacts, admin, 'POST', '/organizations', { name: 'Zebra Holdings' });
    const person = await memberWith('People only', ['contacts:read']);
    expect((await call(contacts, person, 'GET', '/search', undefined, { q: 'zebra' })).body.organizations).toEqual([]);
    expect((await call(contacts, admin, 'GET', '/search', undefined, { q: 'zebra' })).body.organizations).toHaveLength(1);
  });

  it('leaves the team and roles to company admins alone', async () => {
    const ADMIN_ONLY = ['users:read', 'users:create', 'users:update', 'users:manage', 'roles:read', 'roles:create', 'roles:update', 'roles:delete', 'roles:manage'];
    const person = await memberWith('Team lead', ['contacts:read']);
    for (const p of ADMIN_ONLY) {
      expect((await call(users, admin, 'POST', '/roles', { name: `With ${p}`, permissions: ['contacts:read', p] })).status).toBe(400);
      expect((await call(users, admin, 'PATCH', `/roles/${person.roleId}`, { permissions: [p] })).status).toBe(400);
    }
    // A custom role that already held them before this rule.
    const old = await runWithTenant(admin.user.tenantId, () => roleRepo.create({ id: newId(), name: 'Old', permissions: ['contacts:read', ...ADMIN_ONLY] as never, isSystem: false, createdAt: nowIso(), updatedAt: nowIso(), createdBy: admin.user.id, deletedAt: null }));
    const members: TestUser[] = [person, { ...person, roleId: old.id }, await makeUser('manager'), await makeUser('rep'), await makeUser('viewer')];
    for (const m of members) {
      for (const [method, path, body] of [
        ['GET', '/roles'], ['GET', `/roles/${person.roleId}`], ['POST', '/roles', { name: 'Mine', permissions: ['contacts:read'] }], ['PATCH', `/roles/${person.roleId}`, { description: 'x' }], ['DELETE', `/roles/${person.roleId}`],
        ['GET', '/users'], ['PUT', `/users/${person.user.id}/role`, { roleId: person.roleId }], ['PATCH', `/users/${person.user.id}`, { isActive: false }], ['POST', '/users', { email: 'new@example.com', name: 'New', roleId: person.roleId }],
      ] as [string, string, object?][]) expect((await call(users, m, method, path, body)).status, `${m.roleId} ${method} ${path}`).toBe(403);
    }
    expect((await call(users, admin, 'POST', '/roles', { name: 'Fine', permissions: ['contacts:read'] })).status).toBe(201);
  });

  it('does not let built-in roles be edited, even by an admin', async () => {
    const rep = (await call(users, admin, 'GET', '/roles')).body.items.find((r: { name: string; isSystem: boolean }) => r.isSystem && r.name === 'rep');
    expect((await call(users, admin, 'PATCH', `/roles/${rep.id}`, { permissions: [] })).status).toBe(403);
    expect((await call(users, admin, 'PATCH', `/roles/${rep.id}`, { description: 'mine' })).status).toBe(403);
  });
});
