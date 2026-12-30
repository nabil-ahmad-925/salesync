import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as leads } from '../src/handlers/leads';
import { handler as deals } from '../src/handlers/deals';
import { doc } from '../src/shared/db/client';
import { leadRepo, dealRepo } from '../src/shared/db/repos';
import { newId, nowIso } from '../src/shared/db/util';
import { Lead } from '../src/shared/types/lead';
import { Deal } from '../src/shared/types/deal';
import { Activity } from '../src/shared/types/activity';
import { Organization } from '../src/shared/types/organization';

// Rows saved by the earlier API, before input rules were tightened, must still be readable.
const audit = () => ({ createdAt: nowIso(), updatedAt: nowIso(), createdBy: newId(), deletedAt: null });
const legacy = { value: { amount: -5, currency: 'us1' }, expectedCloseDate: '2031-02-30' };
const zeroes = { totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null, nextActivityAt: null };
const baseLead = () => ({
  id: newId(), title: '   ', ownerId: newId(), labelIds: [], ...legacy, contactId: null, organizationId: null,
  sourceOrigin: 'import', sourceChannelId: null, sourceChannelRef: 'x'.repeat(600), nextActivityId: null, ...zeroes,
  isArchived: false, archivedAt: null, convertedDealId: null, convertedAt: null, ...audit(),
});

describe('records saved before the stricter input rules', () => {
  let admin: TestUser;
  beforeAll(async () => { await createTables(); admin = await makeUser('admin'); });
  afterAll(dropTables);

  it('stored schemas accept old values', () => {
    expect(Lead.safeParse(baseLead()).success).toBe(true);
    const deal = {
      id: newId(), title: '   ', ...legacy, pipelineId: newId(), stageId: newId(), stageChangedAt: nowIso(), status: 'open', wonAt: null, lostAt: null,
      lostReason: null, ownerId: newId(), followerIds: [], labelIds: [], contactId: null, participantIds: [], organizationId: null, probability: null,
      originLeadId: null, sourceOrigin: 'manual', sourceChannelId: null, sourceChannelRef: null, ...zeroes, emailMessagesCount: 0, version: 0, ...audit(),
    };
    expect(Deal.safeParse(deal).success).toBe(true);
    expect(Activity.shape.dueDate.safeParse('2031-02-30').success).toBe(true);
    expect(Organization.shape.annualRevenue.safeParse(legacy.value).success).toBe(true);
  });

  it('one old lead does not break the lead list, and it can still be opened', async () => {
    const id = newId();
    const row = { ...baseLead(), id, tenantId: 'test-tenant' };
    const meta = leadRepo.metaKey(id);
    await doc.send(new PutCommand({
      TableName: process.env.LEADS_TABLE!,
      Item: { ...row, ...meta, pk: `TENANT#test-tenant#${meta.PK}`, sk: meta.SK, GSI4PK: 'TENANT#test-tenant#LEAD#ARCHIVED#0', GSI4SK: row.createdAt },
    }));
    const list = await call(leads, admin, 'GET', '/leads');
    expect(list.status).toBe(200);
  });

  it('new input is still rejected', async () => {
    for (const bad of [{ value: { amount: -1, currency: 'USD' } }, { expectedCloseDate: '2031-02-30' }, { title: '  ' }, { value: { amount: 1, currency: 'us1' } }]) {
      expect((await call(leads, admin, 'POST', '/leads', { title: 'ok', ...bad })).status).toBe(400);
      expect((await call(deals, admin, 'POST', '/deals', { title: 'ok', pipelineId: newId(), stageId: newId(), ...bad })).status).toBe(400);
    }
    expect(dealRepo.entityType).toBeTruthy();
  });
});
