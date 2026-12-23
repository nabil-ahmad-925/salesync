import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { AdminCreateUserCommand, AdminDeleteUserCommand, AdminDisableUserCommand, AdminEnableUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as users } from '../src/handlers/users';
import { newId } from '../src/shared/db/util';

const cognito = mockClient(CognitoIdentityProviderClient);
let admin: TestUser; let rep: TestUser; let roles: any[];

beforeAll(async () => {
  process.env.USER_POOL_ID = 'pool';
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep');
  cognito.on(AdminCreateUserCommand).callsFake(async (i) => ({ User: { Attributes: [{ Name: 'sub', Value: newId() }, { Name: 'email', Value: i.Username }] } }));
  cognito.on(AdminDeleteUserCommand).resolves({}); cognito.on(AdminDisableUserCommand).resolves({}); cognito.on(AdminEnableUserCommand).resolves({});
  process.env.USER_POOL_ID = 'pool';
  roles = (await call(users, admin, 'GET', '/roles')).body.items;
});
afterAll(dropTables);

describe('users and roles API', () => {
  it('returns the signed-in user with the role permissions', async () => {
    const me = (await call(users, rep, 'GET', '/me')).body;
    expect(me.role.name).toBe('rep'); expect(me.permissions).toContain('contacts:write'); expect(me.permissions).not.toContain('users:manage');
  });
  it('only admins manage users and roles', async () => {
    expect((await call(users, rep, 'GET', '/users')).status).toBe(403);
    expect((await call(users, rep, 'GET', '/roles')).status).toBe(403);
    expect((await call(users, admin, 'GET', '/users')).body.items.length).toBe(2);
  });
  it('invites a user into Cognito and the core table, with a chosen role', async () => {
    const viewerRole = roles.find((r) => r.name === 'viewer');
    const res = await call(users, admin, 'POST', '/users', { email: 'new@irislabs.net', name: 'New Contact', roleId: viewerRole.id });
    expect(res.status).toBe(201); expect(res.body.roleId).toBe(viewerRole.id);
    expect(cognito.commandCalls(AdminCreateUserCommand)).toHaveLength(1);
    expect((await call(users, admin, 'POST', '/users', { email: 'x@y.z', name: 'X', roleId: newId() })).status).toBe(400);
  });
  it('creates a custom role, protects system roles, and blocks deleting a role in use', async () => {
    const custom = (await call(users, admin, 'POST', '/roles', { name: 'sdr', permissions: ['contacts:read', 'contacts:write'] })).body;
    expect(custom.isSystem).toBe(false);
    expect((await call(users, admin, 'DELETE', `/roles/${roles.find((r) => r.name === 'rep').id}`)).status).toBe(403);
    expect((await call(users, admin, 'POST', '/roles', { name: 'bad', permissions: ['nope:write'] })).status).toBe(400);
    const u = (await call(users, admin, 'POST', '/users', { email: 'sdr@irislabs.net', name: 'S', roleId: custom.id })).body;
    expect((await call(users, admin, 'DELETE', `/roles/${custom.id}`)).status).toBe(409);
    await call(users, admin, 'PUT', `/users/${u.id}/role`, { roleId: roles.find((r) => r.name === 'rep').id });
    expect((await call(users, admin, 'DELETE', `/roles/${custom.id}`)).status).toBe(200);
  });
  it('never lets the last active admin be demoted or deactivated', async () => {
    const repRole = roles.find((r) => r.name === 'rep').id;
    expect((await call(users, admin, 'PUT', `/users/${admin.user.id}/role`, { roleId: repRole })).status).toBe(409);
    expect((await call(users, admin, 'PATCH', `/users/${admin.user.id}`, { isActive: false })).status).toBe(409);
    const second = (await call(users, admin, 'POST', '/users', { email: 'admin2@irislabs.net', name: 'A2', roleId: roles.find((r) => r.name === 'admin').id })).body;
    expect((await call(users, admin, 'PUT', `/users/${admin.user.id}/role`, { roleId: repRole })).status).toBe(200);                              
    expect(second.id).toBeTruthy();
  });
  it('deactivating a user disables them in Cognito', async () => {
    const res = await call(users, admin, 'PATCH', `/users/${rep.user.id}`, { isActive: false });
    expect(res.body.isActive).toBe(false);
    expect(cognito.commandCalls(AdminDisableUserCommand)).toHaveLength(1);
  });
});
