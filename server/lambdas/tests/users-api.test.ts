import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { AdminCreateUserCommand, AdminDisableUserCommand, AdminEnableUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as users } from '../src/handlers/users';
import { newId } from '../src/shared/db/util';

const cognito = mockClient(CognitoIdentityProviderClient);
let admin: TestUser; let roles: { id: string; name: string }[];
const req = (method: string, path: string, body?: unknown) => call(users, admin, method, path, body);
const roleId = (name: string) => roles.find((r) => r.name === name)!.id;

beforeAll(async () => {
  process.env.USER_POOL_ID = 'pool';
  await createTables();
  admin = await makeUser('admin');
  cognito.on(AdminCreateUserCommand).callsFake(async () => ({ User: { Attributes: [{ Name: 'sub', Value: newId() }] } }));
  cognito.on(AdminDisableUserCommand).resolves({}); cognito.on(AdminEnableUserCommand).resolves({});
  roles = (await req('GET', '/roles')).body.items;
});
afterAll(dropTables);

describe('role names', () => {
  it('cannot be blank or repeat another role name in any letter case', async () => {
    expect((await req('POST', '/roles', { name: '   ', permissions: [] })).status).toBe(400);
    for (const name of ['admin', 'Admin', ' viewer ']) expect((await req('POST', '/roles', { name, permissions: [] })).status).toBe(409);
    const a = (await req('POST', '/roles', { name: 'Sales', permissions: [] })).body;
    expect((await req('POST', '/roles', { name: 'sales', permissions: [] })).status).toBe(409);
    expect((await req('PATCH', `/roles/${a.id}`, { name: 'ADMIN' })).status).toBe(409);
    expect((await req('PATCH', `/roles/${a.id}`, { name: 'Sales' })).status).toBe(200);
  });
});

describe('user input', () => {
  it('rejects blank and oversized names', async () => {
    for (const name of ['   ', 'n'.repeat(201)]) {
      expect((await req('POST', '/users', { email: 'a@example.com', name, roleId: roleId('viewer') })).status).toBe(400);
      expect((await req('PATCH', `/users/${admin.user.id}`, { name })).status).toBe(400);
    }
  });
  it('rejects oversized profile fields and unsafe avatar links', async () => {
    for (const body of [{ timezone: 't'.repeat(65) }, { avatarUrl: 'javascript:alert(1)' }, { avatarUrl: `https://a.example/${'a'.repeat(2100)}` }]) {
      expect((await req('PATCH', `/users/${admin.user.id}`, body)).status).toBe(400);
    }
    expect((await req('PATCH', `/users/${admin.user.id}`, { avatarUrl: 'https://a.example/me.png', timezone: 'Asia/Karachi' })).status).toBe(200);
  });
  it('answers huge ids with 404, never 500', async () => {
    const huge = 'x'.repeat(3000);
    for (const [m, p, b] of [['PATCH', `/users/${huge}`, { name: 'x' }], ['PUT', `/users/${huge}/role`, { roleId: roleId('viewer') }], ['GET', `/roles/${huge}`], ['PATCH', `/roles/${huge}`, {}], ['DELETE', `/roles/${huge}`]] as const) {
      expect((await req(m, p, b)).status).toBe(404);
    }
  });
});
