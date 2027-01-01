import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { AdminCreateUserCommand, AdminDeleteUserCommand, AdminGetUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as tenants } from '../src/handlers/tenants';
import { handler as users } from '../src/handlers/users';
import { handler as deals } from '../src/handlers/deals';
import { newId } from '../src/shared/db/util';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { userRepo } from '../src/shared/db/repos';
import { getPlatformTenantId, getTenant, listTenants, setPlatformTenantId } from '../src/shared/domain/tenants';
import { setUpPlatform } from '../src/shared/domain/platform';
import { getSampleState } from '../src/shared/domain/sample-data';
// 6 characters with an uppercase letter, a lowercase letter and a number.
const SIX = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)[A-Za-z\d]{6}$/;

const cognito = mockClient(CognitoIdentityProviderClient);
// Fake Cognito users by email: status as Cognito reports it.
const accounts = new Map<string, { sub: string; status: 'FORCE_CHANGE_PASSWORD' | 'CONFIRMED' }>();
let platformAdmin: TestUser; let platformRep: TestUser;

beforeAll(async () => {
  process.env.USER_POOL_ID = 'pool';
  await createTables();
  await setPlatformTenantId('test-tenant'); // makeUser puts everyone in test-tenant
  platformAdmin = await makeUser('admin'); platformRep = await makeUser('rep');
});
afterAll(async () => { await setPlatformTenantId(null); await dropTables(); }); // test files share memory: leave no platform company behind
beforeEach(() => {
  cognito.reset(); accounts.clear();
  cognito.on(AdminGetUserCommand).callsFake(async (i) => {
    const a = accounts.get(i.Username);
    if (!a) throw Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
    return { Username: i.Username, UserStatus: a.status, Enabled: true, UserAttributes: [{ Name: 'sub', Value: a.sub }] };
  });
  cognito.on(AdminCreateUserCommand).callsFake(async (i) => {
    if (i.MessageAction === 'RESEND') return {};
    const sub = newId(); accounts.set(i.Username, { sub, status: 'FORCE_CHANGE_PASSWORD' });
    return { User: { Attributes: [{ Name: 'sub', Value: sub }, { Name: 'email', Value: i.Username }] } };
  });
  cognito.on(AdminDeleteUserCommand).resolves({});
});

const asUser = (u: { id: string; tenantId: string; email: string }, roleId: string): TestUser => ({ user: { ...u } as TestUser['user'], roleId });

describe('platform admin: companies', () => {
  it('tells the app who the platform admin is', async () => {
    expect((await call(tenants, platformAdmin, 'GET', '/platform/access')).body).toEqual({ isPlatformAdmin: true });
    expect((await call(tenants, platformRep, 'GET', '/platform/access')).body).toEqual({ isPlatformAdmin: false });
  });

  it('nobody is a platform admin until a platform company is set', async () => {
    await setPlatformTenantId(null);
    try {
      expect((await call(tenants, platformAdmin, 'GET', '/platform/access')).body).toEqual({ isPlatformAdmin: false });
      expect((await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: 'X', adminName: 'Y', adminEmail: 'y@x.dev' })).status).toBe(403);
    } finally { await setPlatformTenantId('test-tenant'); }
  });

  it('the platform admin has no Team: the people actions are refused', async () => {
    expect((await call(users, platformAdmin, 'GET', '/users')).status).toBe(403);
    expect((await call(users, platformAdmin, 'POST', '/users', { email: 'x@salesync.dev', name: 'X', roleId: platformRep.roleId })).status).toBe(403);
    expect((await call(users, platformAdmin, 'PATCH', `/users/${platformRep.user.id}`, { isActive: false })).status).toBe(403);
    expect((await call(users, platformAdmin, 'PUT', `/users/${platformRep.user.id}/role`, { roleId: platformAdmin.roleId })).status).toBe(403);
    expect((await call(users, platformAdmin, 'POST', `/users/${platformRep.user.id}/resend-invite`)).status).toBe(403);
    expect((await call(users, platformAdmin, 'GET', '/me')).status).toBe(200); // My account still works
    expect(cognito.commandCalls(AdminCreateUserCommand)).toHaveLength(0);
  });

  it('only the platform admin can list or create companies', async () => {
    expect((await call(tenants, platformRep, 'GET', '/tenants')).status).toBe(403);
    expect((await call(tenants, platformRep, 'POST', '/tenants', { companyName: 'X', adminName: 'Y', adminEmail: 'y@x.dev' })).status).toBe(403);
  });

  it('manages the custom roles of a company, and only the platform admin can', async () => {
    const make = async (n: string) => (await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: n, adminName: 'A', adminEmail: `${n}@roles.dev` })).body;
    const [one, two] = [await make('one'), await make('two')];
    const roles = `/tenants/${one.id}/roles`;
    const made = await call(tenants, platformAdmin, 'POST', roles, { name: 'Supervisor', permissions: ['deals:read'] });
    expect(made.status).toBe(201);
    const names = async (id: string) => (await call(tenants, platformAdmin, 'GET', `/tenants/${id}/roles`)).body.items.map((r: { name: string }) => r.name);
    expect(await names(one.id)).toContain('Supervisor');
    expect(await names(two.id)).not.toContain('Supervisor');
    // The company's own admin sees it, and it works there.
    const items = (await call(tenants, platformAdmin, 'GET', roles)).body.items as { id: string; name: string; isSystem: boolean }[];
    const admin = asUser({ id: one.adminUserId, tenantId: one.id, email: 'one@roles.dev' }, items.find((r) => r.isSystem && r.name === 'admin')!.id);
    expect((await call(users, admin, 'GET', `/roles/${made.body.id}`)).body.permissions).toEqual(['deals:read']);
    expect((await call(deals, { ...admin, roleId: made.body.id }, 'GET', '/deals')).status).toBe(200);
    expect((await call(deals, { ...admin, roleId: made.body.id }, 'POST', '/deals', {})).status).toBe(403);

    expect((await call(tenants, platformAdmin, 'PATCH', `${roles}/${made.body.id}`, { permissions: ['deals:read', 'leads:read'] })).body.permissions).toEqual(['deals:read', 'leads:read']);
    expect((await call(tenants, platformAdmin, 'PATCH', `/tenants/${two.id}/roles/${made.body.id}`, { name: 'X' })).status).toBe(404);
    expect((await call(tenants, platformAdmin, 'POST', roles, { name: 'Bad', permissions: ['roles:create'] })).status).toBe(400);
    const rep = items.find((r) => r.name === 'rep')!;
    expect((await call(tenants, platformAdmin, 'PATCH', `${roles}/${rep.id}`, { permissions: [] })).status).toBe(403);
    expect((await call(tenants, platformAdmin, 'GET', '/tenants/nothing/roles')).status).toBe(404);
    // Neither a company admin nor the platform company's other people can reach any company this way.
    for (const who of [admin, platformRep]) for (const [m, p, b] of [['GET', roles], ['POST', `/tenants/${two.id}/roles`, { name: 'Y', permissions: ['deals:read'] }], ['PATCH', `${roles}/${made.body.id}`, { name: 'Y' }], ['DELETE', `${roles}/${made.body.id}`]] as [string, string, object?][])
      expect((await call(tenants, who, m, p, b)).status).toBe(403);
    expect((await call(tenants, platformAdmin, 'DELETE', `${roles}/${made.body.id}`)).status).toBe(200);
    expect(await names(one.id)).not.toContain('Supervisor');
  });

  it('rejects bad input', async () => {
    expect((await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: '  ', adminName: 'A', adminEmail: 'a@b.dev' })).status).toBe(400);
    expect((await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: 'Acme', adminName: 'A', adminEmail: 'not-an-email' })).status).toBe(400);
  });

  it('creates a separate company with its defaults and invites its admin', async () => {
    const res = await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: ' Acme Corp ', adminName: 'Ayesha Khan', adminEmail: 'Ayesha@Acme.dev' });
    expect(res.status).toBe(201);
    const t = res.body;
    expect(t).toMatchObject({ name: 'Acme Corp', adminEmail: 'ayesha@acme.dev', status: 'active', adminStatus: 'invited', isPlatform: false });
    expect(t.id).not.toBe('test-tenant');

    // Cognito sent the temporary-password email to the admin.
    const invite = cognito.commandCalls(AdminCreateUserCommand)[0]!.args[0].input;
    expect(invite).toMatchObject({ Username: 'ayesha@acme.dev', DesiredDeliveryMediums: ['EMAIL'] });
    expect(invite.TemporaryPassword).toMatch(SIX);

    // The admin's record sits in the new company, with that company's admin role.
    const admin = await runWithTenant(t.id, () => userRepo.require(t.adminUserId, 'user'));
    expect(admin.tenantId).toBe(t.id);
    const newAdmin = asUser(admin, admin.roleId);
    const me = (await call(users, newAdmin, 'GET', '/me')).body;
    expect(me.role.name).toBe('admin');
    expect(me.permissions).toContain('users:manage');

    // The company got its own four roles and two pipelines.
    expect((await call(users, newAdmin, 'GET', '/roles')).body.items.map((r: { name: string }) => r.name).sort()).toEqual(['admin', 'manager', 'rep', 'viewer']);
    expect((await call(deals, newAdmin, 'GET', '/pipelines')).body.items.map((p: { name: string }) => p.name).sort()).toEqual(['LinkedIn', 'Upwork']);
    // Its example records wait for the first open (tests/sample-data.test.ts covers making them).
    expect((await runWithTenant(t.id, getSampleState))?.status).toBe('pending');

    // Separate data: the new admin sees only their own company's people, and is not a platform admin.
    const people = (await call(users, newAdmin, 'GET', '/users')).body.items;
    expect(people.map((u: { email: string }) => u.email)).toEqual(['ayesha@acme.dev']);
    expect((await call(tenants, newAdmin, 'GET', '/platform/access')).body.isPlatformAdmin).toBe(false);
    expect((await call(tenants, newAdmin, 'GET', '/tenants')).status).toBe(403);
    // ...and the platform's own people list does not include them.
    const platformPeople = await runWithTenant('test-tenant', () => userRepo.all('TYPE#USER', { index: 'GSI2' }));
    expect(platformPeople.some((u) => u.email === 'ayesha@acme.dev')).toBe(false);
  });

  it('refuses an email that already has an account, without creating a company', async () => {
    accounts.set('taken@acme.dev', { sub: newId(), status: 'CONFIRMED' });
    const before = (await listTenants()).length;
    const res = await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: 'Dup', adminName: 'D', adminEmail: 'taken@acme.dev' });
    expect(res.status).toBe(409);
    expect((await listTenants()).length).toBe(before);
    expect(cognito.commandCalls(AdminCreateUserCommand)).toHaveLength(0);
  });

  it('lists companies with each admin invite state, and resends an invite only before first sign-in', async () => {
    const a = (await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: 'Beta', adminName: 'B', adminEmail: 'b@beta.dev' })).body;
    const c = (await call(tenants, platformAdmin, 'POST', '/tenants', { companyName: 'Gamma', adminName: 'G', adminEmail: 'g@gamma.dev' })).body;
    accounts.get('g@gamma.dev')!.status = 'CONFIRMED';

    const list = (await call(tenants, platformAdmin, 'GET', '/tenants')).body.items;
    expect(list.find((x: { id: string }) => x.id === a.id).adminStatus).toBe('invited');
    expect(list.find((x: { id: string }) => x.id === c.id).adminStatus).toBe('active');
    expect(list[0].id).toBe(c.id); // newest first

    expect((await call(tenants, platformAdmin, 'POST', `/tenants/${a.id}/resend-invite`)).status).toBe(200);
    expect(cognito.commandCalls(AdminCreateUserCommand).find((x) => x.args[0].input.MessageAction === 'RESEND')!.args[0].input.TemporaryPassword).toMatch(SIX);
    expect((await call(tenants, platformAdmin, 'POST', `/tenants/${c.id}/resend-invite`)).status).toBe(409);
    expect((await call(tenants, platformAdmin, 'POST', `/tenants/${newId()}/resend-invite`)).status).toBe(404);
    expect((await call(tenants, platformRep, 'POST', `/tenants/${a.id}/resend-invite`)).status).toBe(403);
  });
});

describe('platform setup on deploy (no script, no tenant id to copy)', () => {
  it('on a fresh install: invites the admin, creates the company with its defaults, and makes them the platform admin', async () => {
    await setPlatformTenantId(null);
    const r = await setUpPlatform({ adminEmail: ' Owner@Salesync.dev ', adminName: 'Owner', companyName: 'Salesync' }, cognito as never as CognitoIdentityProviderClient);
    expect(r).toMatchObject({ invited: true, createdCompany: true });
    expect(r.tenantId).not.toBe('test-tenant');
    expect(cognito.commandCalls(AdminCreateUserCommand)[0]!.args[0].input).toMatchObject({ Username: 'owner@salesync.dev', DesiredDeliveryMediums: ['EMAIL'] });
    expect(cognito.commandCalls(AdminCreateUserCommand)[0]!.args[0].input.TemporaryPassword).toMatch(SIX);
    expect(await getPlatformTenantId()).toBe(r.tenantId);
    expect(await getTenant(r.tenantId)).toMatchObject({ name: 'Salesync', adminEmail: 'owner@salesync.dev', status: 'active' });

    const admin = await runWithTenant(r.tenantId, () => userRepo.require(r.adminUserId, 'user'));
    const owner = asUser(admin, admin.roleId);
    expect((await call(tenants, owner, 'GET', '/platform/access')).body).toEqual({ isPlatformAdmin: true });
    expect((await call(deals, owner, 'GET', '/pipelines')).body.items.map((p: { name: string }) => p.name).sort()).toEqual(['LinkedIn', 'Upwork']);
    // The old platform company's admin is no longer a platform admin.
    expect((await call(tenants, platformAdmin, 'GET', '/platform/access')).body).toEqual({ isPlatformAdmin: false });

    // The next deploy changes nothing: no second email, no second company, no duplicate roles.
    expect(await runWithTenant(r.tenantId, getSampleState)).toBeNull();   // the platform never gets sample data
    const again = await setUpPlatform({ adminEmail: 'owner@salesync.dev' }, cognito as never as CognitoIdentityProviderClient);
    expect(again).toEqual({ tenantId: r.tenantId, adminUserId: r.adminUserId, invited: false, createdCompany: false });
    expect(cognito.commandCalls(AdminCreateUserCommand)).toHaveLength(1);
    expect((await call(users, owner, 'GET', '/roles')).body.items).toHaveLength(4);
  });

  it('with an admin already in AWS: uses their existing company, sends no email, and restores their admin role', async () => {
    const existing = await makeUser('rep');
    accounts.set(existing.user.email, { sub: existing.user.id, status: 'CONFIRMED' });
    const r = await setUpPlatform({ adminEmail: existing.user.email }, cognito as never as CognitoIdentityProviderClient);
    expect(r).toMatchObject({ tenantId: 'test-tenant', adminUserId: existing.user.id, invited: false });
    expect(cognito.commandCalls(AdminCreateUserCommand)).toHaveLength(0);
    expect(await getPlatformTenantId()).toBe('test-tenant');
    expect(await getTenant('test-tenant')).toMatchObject({ adminEmail: existing.user.email, status: 'active' });

    const after = await runWithTenant('test-tenant', () => userRepo.require(existing.user.id, 'user'));
    const me = (await call(users, asUser(after, after.roleId), 'GET', '/me')).body;
    expect(me.role.name).toBe('admin');
    expect((await call(tenants, asUser(after, after.roleId), 'GET', '/platform/access')).body).toEqual({ isPlatformAdmin: true });
  });
});
