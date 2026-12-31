import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { AdminCreateUserCommand, AdminDeleteUserCommand, AdminDisableUserCommand, AdminEnableUserCommand, AdminGetUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as users } from '../src/handlers/users';
import { newId } from '../src/shared/db/util';
// 6 characters with an uppercase letter, a lowercase letter and a number.
const SIX = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)[A-Za-z\d]{6}$/;

// The Team screen: a company admin invites, manages and re-invites their own people.
const cognito = mockClient(CognitoIdentityProviderClient);
const accounts = new Map<string, { status: 'FORCE_CHANGE_PASSWORD' | 'CONFIRMED'; enabled: boolean }>();
let admin: TestUser; let rep: TestUser;

beforeAll(async () => {
  process.env.USER_POOL_ID = 'pool';
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep');
});
afterAll(dropTables);
beforeEach(() => {
  cognito.reset(); accounts.clear();
  accounts.set(admin.user.email, { status: 'CONFIRMED', enabled: true });
  accounts.set(rep.user.email, { status: 'CONFIRMED', enabled: true });
  cognito.on(AdminGetUserCommand).callsFake(async (i) => {
    const a = accounts.get(i.Username);
    if (!a) throw Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
    return { Username: i.Username, UserStatus: a.status, Enabled: a.enabled };
  });
  cognito.on(AdminCreateUserCommand).callsFake(async (i) => {
    if (i.MessageAction === 'RESEND') return {};
    if (accounts.has(i.Username)) throw Object.assign(new Error('exists'), { name: 'UsernameExistsException' });
    accounts.set(i.Username, { status: 'FORCE_CHANGE_PASSWORD', enabled: true });
    return { User: { Attributes: [{ Name: 'sub', Value: newId() }] } };
  });
  cognito.on(AdminDisableUserCommand).callsFake(async (i) => { accounts.get(i.Username)!.enabled = false; return {}; });
  cognito.on(AdminEnableUserCommand).callsFake(async (i) => { accounts.get(i.Username)!.enabled = true; return {}; });
  cognito.on(AdminDeleteUserCommand).resolves({});
});

const roleId = async (name: string) => (await call(users, admin, 'GET', '/roles')).body.items.find((r: { name: string }) => r.name === name).id as string;
const list = async () => (await call(users, admin, 'GET', '/users', undefined, { limit: '100' })).body.items as { id: string; email: string; inviteStatus: string; isActive: boolean }[];

describe('team screen', () => {
  it('lists people with their sign-in state, and resends an invite only before the first sign-in', async () => {
    const invited = (await call(users, admin, 'POST', '/users', { email: 'new.rep@test.dev', name: 'New Rep', roleId: await roleId('rep') })).body;
    const people = await list();
    expect(people.find((u) => u.id === invited.id)!.inviteStatus).toBe('invited');
    expect(cognito.commandCalls(AdminCreateUserCommand).find((c) => c.args[0].input.Username === 'new.rep@test.dev')!.args[0].input.TemporaryPassword).toMatch(SIX);
    expect(people.find((u) => u.id === rep.user.id)!.inviteStatus).toBe('active');

    expect((await call(users, admin, 'POST', `/users/${invited.id}/resend-invite`)).status).toBe(200);
    expect(cognito.commandCalls(AdminCreateUserCommand).find((c) => c.args[0].input.MessageAction === 'RESEND' && c.args[0].input.Username === 'new.rep@test.dev')!.args[0].input.TemporaryPassword).toMatch(SIX);
    expect((await call(users, admin, 'POST', `/users/${rep.user.id}/resend-invite`)).status).toBe(409); // already signed in
    expect((await call(users, admin, 'POST', `/users/${newId()}/resend-invite`)).status).toBe(404);
    expect((await call(users, rep, 'POST', `/users/${invited.id}/resend-invite`)).status).toBe(403);

    // A deactivated person shows as disabled and can't be re-invited until reactivated.
    expect((await call(users, admin, 'PATCH', `/users/${invited.id}`, { isActive: false })).status).toBe(200);
    expect((await list()).find((u) => u.id === invited.id)!.inviteStatus).toBe('disabled');
    expect((await call(users, admin, 'POST', `/users/${invited.id}/resend-invite`)).status).toBe(409);
  });

  it('refuses an email that already has an account', async () => {
    const res = await call(users, admin, 'POST', '/users', { email: rep.user.email, name: 'Again', roleId: await roleId('rep') });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already has a Salesync account/);
  });

  it('an admin cannot deactivate themselves, even when another admin exists', async () => {
    const other = await makeUser('admin');
    accounts.set(other.user.email, { status: 'CONFIRMED', enabled: true });
    expect((await call(users, admin, 'PATCH', `/users/${admin.user.id}`, { isActive: false })).status).toBe(409);
    expect((await call(users, admin, 'PATCH', `/users/${other.user.id}`, { isActive: false })).status).toBe(200);
  });
});

describe('my account', () => {
  it('anyone can change their own name and timezone, but not their role or status', async () => {
    const res = await call(users, rep, 'PATCH', '/me', { name: '  Renamed Rep ', timezone: 'Asia/Karachi' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Renamed Rep', timezone: 'Asia/Karachi' });
    expect((await call(users, rep, 'GET', '/me')).body.user.name).toBe('Renamed Rep');
    expect((await call(users, rep, 'PATCH', '/me', { name: '' })).status).toBe(400);
    const sneaky = await call(users, rep, 'PATCH', '/me', { isActive: false, roleId: await roleId('admin') });
    expect(sneaky.body.roleId ?? rep.roleId).toBe(rep.roleId);
    expect((await call(users, rep, 'GET', '/me')).body.role.name).toBe('rep');
  });
});
