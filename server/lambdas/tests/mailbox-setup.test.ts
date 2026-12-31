import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as calendar } from '../src/handlers/calendar';
import { emailAccountRepo } from '../src/shared/db/repos';
import { newId, nowIso } from '../src/shared/db/util';
import { runWithTenant } from '../src/shared/db/tenant-context';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());

let admin: TestUser; let other: TestUser;
beforeAll(async () => { await createTables(); admin = await makeUser('admin'); other = await makeUser('manager'); });
afterAll(dropTables);

const mailbox = async (ownerId: string) => {
  const now = nowIso();
  return runWithTenant('test-tenant', () => emailAccountRepo.create({ id: newId(), ownerId, provider: 'google', address: `${newId()}@example.com`, isShared: false, scopes: [], credentialsEnc: 'x', status: 'connected', statusMessage: null,
    syncCursor: null, lastSyncAt: null, visibility: 'private', setupPending: true, syncSince: null, syncFolders: null, createdAt: now, updatedAt: now, createdBy: ownerId, deletedAt: null }));
};
const start = (id: string, as: TestUser, body: unknown = { visibility: 'shared', pastDays: 3, folders: null }) => call(calendar, as, 'POST', `/integrations/accounts/${id}/start-sync`, body);

describe('mailbox setup', () => {
  it('saves the choices once, only for the owner', async () => {
    const box = await mailbox(admin.user.id);
    expect((await start(box.id, other)).status).toBe(403);
    expect((await start(box.id, admin, { visibility: 'everyone', pastDays: 3, folders: null })).status).toBe(400);
    expect((await start(box.id, admin, { visibility: 'shared', pastDays: 3, folders: [] })).status).toBe(400);
    const res = await start(box.id, admin, { visibility: 'shared', pastDays: 3, folders: ['INBOX'] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ visibility: 'shared', setupPending: false, syncFolders: ['INBOX'] });
    expect(res.body.credentialsEnc).toBeUndefined();
    expect(Date.now() - Date.parse(res.body.syncSince)).toBeGreaterThan(2.9 * 86_400_000);
    expect((await start(box.id, admin)).status).toBe(409);
  });
});
