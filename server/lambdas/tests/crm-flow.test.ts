import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());

import { call, createTables, dropTables, makeUser, scanAll, type TestUser } from './helpers';
import { runWithTenant } from '../src/shared/db/tenant-context';
import { handler as contacts } from '../src/handlers/contacts';
import { handler as leads } from '../src/handlers/leads';
import { handler as deals } from '../src/handlers/deals';
import { handler as activities } from '../src/handlers/activities';
import { handler as insights } from '../src/handlers/insights';
import { handler as projects } from '../src/handlers/projects';
import { handler as canvas } from '../src/handlers/canvas';
import { handler as settings } from '../src/handlers/settings';
import { handler as notes } from '../src/handlers/notes';
import { applyEvent } from '../src/handlers/background/aggregator';
import { CrmEvent } from '../src/shared/types/event';
import { tables } from '../src/shared/db/client';
import { newId } from '../src/shared/db/util';

let admin: TestUser; let rep: TestUser; let viewer: TestUser;
let linkedin: any; let channelId: string;
const stagesOf = (p: any): { id: string; name: string }[] => p.stages;

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin'); rep = await makeUser('rep'); viewer = await makeUser('viewer');
  channelId = (await call(settings, admin, 'POST', '/channels', { key: 'linkedin', name: 'LinkedIn' })).body.id;
  linkedin = (await call(deals, admin, 'POST', '/pipelines', { name: 'LinkedIn', defaultChannelId: channelId, stages: [{ name: 'Qualified' }, { name: 'Demo Scheduled' }, { name: 'Contract Signed' }] })).body;
});
afterAll(dropTables);

describe('contacts', () => {
  let org: any; let contact: any;
  it('creates an organization and a contact, keeps the contacts count, and blocks a duplicate email', async () => {
    org = (await call(contacts, admin, 'POST', '/organizations', { name: 'Acme Corp' })).body;
    const res = await call(contacts, admin, 'POST', '/contacts', { firstName: 'Ada', lastName: 'Lovelace', organizationId: org.id, emails: [{ value: 'Ada@Acme.com', label: 'work', primary: true }], sourceChannelId: channelId });
    expect(res.status).toBe(201);
    contact = res.body;
    expect(contact.name).toBe('Ada Lovelace');
    expect(contact.emails[0].value).toBe('ada@acme.com');
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body.contactsCount).toBe(1);
    const dup = await call(contacts, admin, 'POST', '/contacts', { firstName: 'Ada', emails: [{ value: 'ada@acme.com', label: 'work', primary: true }] });
    expect(dup.status).toBe(409); expect(dup.body.error).toBe('duplicate');
    expect((await call(contacts, admin, 'GET', '/organizations/' + org.id)).body.contactsCount).toBe(1);
  });
  it('lists, searches by name prefix and by exact email, and filters', async () => {
    await call(contacts, admin, 'POST', '/contacts', { firstName: 'Grace', lastName: 'Hopper' });
    const all = await call(contacts, admin, 'GET', '/contacts');
    expect(all.body.items.map((p: any) => p.name).sort()).toEqual(['Ada Lovelace', 'Grace Hopper']);
    expect((await call(contacts, admin, 'GET', '/contacts', undefined, { q: 'gra' })).body.items[0].name).toBe('Grace Hopper');
    expect((await call(contacts, admin, 'GET', '/search', undefined, { q: 'ada@acme.com' })).body.contacts[0].id).toBe(contact.id);
    expect((await call(contacts, admin, 'GET', '/contacts', undefined, { organizationId: org.id })).body.items).toHaveLength(1);
    expect((await call(contacts, admin, 'GET', '/contacts', undefined, { sourceChannelId: channelId })).body.items).toHaveLength(1);
    const adhoc = (f: object) => call(contacts, admin, 'GET', '/contacts', undefined, { filter: JSON.stringify(f) });
    expect((await adhoc({ match: 'all', conditions: [{ field: 'name', operator: 'contains', value: 'hopper' }] })).body.items.map((p: any) => p.name)).toEqual(['Grace Hopper']);
    expect((await adhoc({ match: 'all', conditions: [{ field: 'totalActivities', operator: 'gt', value: 0 }] })).body.items).toHaveLength(0);
    expect((await call(contacts, admin, 'GET', '/contacts', undefined, { filter: 'not json' })).status).toBe(400);
  });
  it('moving a contact to another organization moves the counts', async () => {
    const other = (await call(contacts, admin, 'POST', '/organizations', { name: 'Globex' })).body;
    await call(contacts, admin, 'PATCH', `/contacts/${contact.id}`, { organizationId: other.id });
    expect((await call(contacts, admin, 'GET', `/organizations/${org.id}`)).body.contactsCount).toBe(0);
    expect((await call(contacts, admin, 'GET', `/organizations/${other.id}`)).body.contactsCount).toBe(1);
    await call(contacts, admin, 'PATCH', `/contacts/${contact.id}`, { organizationId: org.id });
  });
  it('enforces roles: viewers read only, reps delete only what they own', async () => {
    expect((await call(contacts, viewer, 'GET', '/contacts')).status).toBe(200);
    expect((await call(contacts, viewer, 'POST', '/contacts', { firstName: 'No' })).status).toBe(403);
    expect((await call(contacts, rep, 'DELETE', `/contacts/${contact.id}`)).status).toBe(403);
    const mine = (await call(contacts, rep, 'POST', '/contacts', { firstName: 'Mine' })).body;
    expect((await call(contacts, rep, 'DELETE', `/contacts/${mine.id}`)).status).toBe(200);
    expect((await call(contacts, admin, 'GET', `/contacts/${mine.id}`)).status).toBe(404);
    expect((await call(contacts, admin, 'POST', '/contacts', { lastName: 'missing first name' })).status).toBe(400);
  });
  it('merges two contacts and repoints what belonged to the source', async () => {
    const a = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Dup', emails: [{ value: 'dup1@x.com', label: 'work', primary: true }], phones: [{ value: '555-0100', label: 'work', primary: true }] })).body;
    const b = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Dup', emails: [{ value: 'dup2@x.com', label: 'work', primary: true }], phones: [{ value: '555-0100', label: 'work', primary: true }] })).body;
    const dups = (await call(contacts, admin, 'GET', '/contacts/duplicates')).body.items;
    expect(dups.some((g: any[]) => g.some((p) => p.id === a.id) && g.some((p) => p.id === b.id))).toBe(true);
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Merge deal', pipelineId: linkedin.id, stageId: stagesOf(linkedin)[0]!.id, contactId: b.id })).body;
    const merged = await call(contacts, admin, 'POST', '/contacts/merge', { targetId: a.id, sourceId: b.id });
    expect(merged.status).toBe(200);
    expect(merged.body.emails.map((e: any) => e.value).sort()).toEqual(['dup1@x.com', 'dup2@x.com']);
    expect(merged.body.openDealsCount).toBe(1);
    expect((await call(deals, admin, 'GET', `/deals/${deal.id}`)).body.contactId).toBe(a.id);
    expect((await call(contacts, admin, 'GET', `/contacts/${b.id}`)).status).toBe(404);
    expect((await call(contacts, admin, 'POST', '/contacts', { firstName: 'Reuse', emails: [{ value: 'dup2@x.com', label: 'work', primary: true }] })).status).toBe(409);                                   
  });
});

describe('leads to deals', () => {
  let lead: any; let deal: any;
  it('converts a lead into a deal in the chosen stage, archives the lead and links back', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Lena', sourceChannelId: channelId })).body;
    lead = (await call(leads, admin, 'POST', '/leads', { title: 'Lena website', contactId: contact.id, value: { amount: 455, currency: 'PKR' }, sourceChannelId: channelId })).body;
    expect((await call(leads, admin, 'GET', '/leads')).body.items.map((l: any) => l.id)).toContain(lead.id);
    const stage = stagesOf(linkedin)[1]!;
    const conv = await call(leads, admin, 'POST', `/leads/${lead.id}/convert`, { pipelineId: linkedin.id, stageId: stage.id });
    expect(conv.status).toBe(201);
    deal = conv.body.deal;
    expect(deal).toMatchObject({ title: 'Lena website', stageId: stage.id, originLeadId: lead.id, value: { amount: 455, currency: 'PKR' }, contactId: contact.id, status: 'open' });
    const after = (await call(leads, admin, 'GET', `/leads/${lead.id}`)).body;
    expect(after).toMatchObject({ isArchived: true, convertedDealId: deal.id });
    expect((await call(leads, admin, 'GET', '/leads')).body.items.map((l: any) => l.id)).not.toContain(lead.id);
    expect((await call(leads, admin, 'GET', '/leads', undefined, { archived: 'true' })).body.items.map((l: any) => l.id)).toContain(lead.id);
    expect((await call(deals, admin, 'GET', `/deals/${deal.id}`)).body.originLead.id).toBe(lead.id);
    expect((await call(contacts, admin, 'GET', `/contacts/${contact.id}`)).body.openDealsCount).toBe(1);
    expect((await call(leads, admin, 'POST', `/leads/${lead.id}/convert`, { pipelineId: linkedin.id, stageId: stage.id })).status).toBe(409);                  
  });
  it('shows the deal on the board with column totals, then moves it', async () => {
    const [q, demo, signed] = stagesOf(linkedin);
    let board = (await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: linkedin.id })).body;
    const col = board.columns.find((c: any) => c.stage.id === demo!.id);
    expect(col.deals.map((d: any) => d.id)).toEqual([deal.id]);
    expect(col.totals).toEqual({ count: 1, byCurrency: { PKR: 455 } });
    expect(col.deals[0].activityWarning).toBe(true);                        
    await call(deals, admin, 'POST', `/deals/${deal.id}/move`, { stageId: signed!.id });
    board = (await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: linkedin.id })).body;
    expect(board.columns.find((c: any) => c.stage.id === demo!.id).deals).toHaveLength(0);
    expect(board.columns.find((c: any) => c.stage.id === signed!.id).deals[0].id).toBe(deal.id);
    expect(q).toBeTruthy();
  });
  it('rejects a stale deal edit with 409', async () => {
    const cur = (await call(deals, admin, 'GET', `/deals/${deal.id}`)).body;
    expect((await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { title: 'Edit 1', version: cur.version })).status).toBe(200);
    const stale = await call(deals, admin, 'PATCH', `/deals/${deal.id}`, { title: 'Edit 2', version: cur.version });
    expect(stale.status).toBe(409); expect(stale.body.error).toBe('conflict');
  });
  it('closes a deal as won, updating counters, and reopens it', async () => {
    const won = await call(deals, admin, 'POST', `/deals/${deal.id}/won`);
    expect(won.body).toMatchObject({ status: 'won' });
    const contactId = won.body.contactId;
    expect((await call(contacts, admin, 'GET', `/contacts/${contactId}`)).body).toMatchObject({ openDealsCount: 0, closedDealsCount: 1 });
    expect((await call(deals, admin, 'POST', `/deals/${deal.id}/lost`, {})).status).toBe(409);
    const board = (await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: linkedin.id, showClosed: 'true' })).body;
    expect(board.closed.won.deals[0].id).toBe(deal.id);
    await call(deals, admin, 'POST', `/deals/${deal.id}/reopen`);
    expect((await call(contacts, admin, 'GET', `/contacts/${contactId}`)).body).toMatchObject({ openDealsCount: 1, closedDealsCount: 0 });
  });
  it('edits the stage list: reorders, inserts, and refuses to delete a stage that still holds deals', async () => {
    const [q, demo, signed] = stagesOf(linkedin);
    const d2 = (await call(deals, admin, 'POST', '/deals', { title: 'Stuck', pipelineId: linkedin.id, stageId: q!.id })).body;
    const blocked = await call(deals, admin, 'PUT', `/pipelines/${linkedin.id}/stages`, { stages: [{ id: demo!.id, name: 'Demo Scheduled' }, { id: signed!.id, name: 'Contract Signed' }] });
    expect(blocked.status).toBe(409);
    const ok = await call(deals, admin, 'PUT', `/pipelines/${linkedin.id}/stages`, {
      stages: [{ id: demo!.id, name: 'Demo Scheduled', rottenAfterDays: 7 }, { name: 'Proposal Made', probability: 60 }, { id: signed!.id, name: 'Contract Signed' }], moveDealsTo: { [q!.id]: demo!.id },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.stages.map((s: any) => s.name)).toEqual(['Demo Scheduled', 'Proposal Made', 'Contract Signed']);
    expect((await call(deals, admin, 'GET', `/deals/${d2.id}`)).body.stageId).toBe(demo!.id);
    expect((await call(deals, admin, 'GET', '/pipelines')).body.items[0].stages).toHaveLength(3);
    linkedin = { ...linkedin, stages: ok.body.stages };
    expect((await call(deals, viewer, 'PUT', `/pipelines/${linkedin.id}/stages`, { stages: [{ name: 'x' }] })).status).toBe(403);
  });
  it('keeps pipelines independent: a second pipeline has its own stages', async () => {
    const upwork = (await call(deals, admin, 'POST', '/pipelines', { name: 'Upwork', stages: [{ name: 'Proposal Sent' }, { name: 'Hired' }] })).body;
    expect((await call(deals, admin, 'GET', '/deals/board', undefined, { pipelineId: upwork.id })).body.columns.map((c: any) => c.stage.name)).toEqual(['Proposal Sent', 'Hired']);
    expect((await call(deals, admin, 'POST', '/deals', { title: 'Wrong', pipelineId: upwork.id, stageId: stagesOf(linkedin)[0]!.id })).status).toBe(400);
    expect((await call(deals, admin, 'DELETE', `/pipelines/${upwork.id}`)).status).toBe(200);
    expect((await call(deals, admin, 'DELETE', `/pipelines/${linkedin.id}`)).status).toBe(409);
  });
});

describe('activities and notes', () => {
  it('keeps activity counters and next activity in step, and books a meeting', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Act', sourceChannelId: channelId })).body;
    const participant = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Activity guest' })).body;
    const missingContactId = '0'.repeat(26);
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Act deal', pipelineId: linkedin.id, stageId: stagesOf(linkedin)[0]!.id, contactId: contact.id })).body;
    const a1 = (await call(activities, admin, 'POST', '/activities', { type: 'meeting', subject: 'Intro call', dueDate: '2030-01-10', dueTime: '10:00', dealId: deal.id, participantIds: [participant.id] })).body;
    const a2 = (await call(activities, admin, 'POST', '/activities', { type: 'task', subject: 'Send deck', dueDate: '2030-01-05', dealId: deal.id })).body;
    expect((await call(activities, admin, 'POST', '/activities', { type: 'task', subject: 'Invalid contact', dueDate: '2030-01-05', contactId: missingContactId })).status).toBe(404);
    expect((await call(activities, admin, 'PATCH', `/activities/${a1.id}`, { participantIds: [missingContactId] })).status).toBe(404);
    expect((await call(activities, admin, 'GET', '/activities', undefined, { contactId: participant.id })).body.items.map((a: any) => a.id)).toContain(a1.id);
    expect((await call(contacts, admin, 'GET', `/contacts/${participant.id}`)).body.totalActivities).toBe(1);
    let d = (await call(deals, admin, 'GET', `/deals/${deal.id}`)).body;
    expect(d).toMatchObject({ totalActivities: 2, undoneActivities: 2, doneActivities: 0, nextActivityAt: '2030-01-05T23:59:00.000Z' });
    expect((await call(contacts, admin, 'GET', `/contacts/${contact.id}`)).body.totalActivities).toBe(2);
    await call(activities, admin, 'POST', `/activities/${a1.id}/done`, {});
    d = (await call(deals, admin, 'GET', `/deals/${deal.id}`)).body;
    expect(d).toMatchObject({ totalActivities: 2, undoneActivities: 1, doneActivities: 1 });
    expect((await call(activities, admin, 'GET', '/activities', undefined, { dealId: deal.id })).body.items).toHaveLength(2);
    expect((await call(activities, admin, 'GET', '/activities', undefined, { done: 'true' })).body.items.map((a: any) => a.id)).toEqual([a1.id]);
    expect((await call(activities, admin, 'GET', '/activities', undefined, { done: 'all', from: '2030-01-05', to: '2030-01-10' })).body.items.map((a: any) => a.id)).toEqual([a2.id, a1.id]);
    await call(activities, admin, 'DELETE', `/activities/${a1.id}`);
    expect((await call(deals, admin, 'GET', `/deals/${deal.id}`)).body).toMatchObject({ totalActivities: 1, doneActivities: 0, undoneActivities: 1 });
    const events = await scanAll(tables.events);
    expect(events.filter((e) => e.type === 'meeting_booked' && e.entityId === a1.id)).toHaveLength(1);
  });
  it('stores notes linked to several records and lists them pinned first', async () => {
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Noted' })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'N deal', pipelineId: linkedin.id, stageId: stagesOf(linkedin)[0]!.id, contactId: contact.id })).body;
    const links = { contactIds: [contact.id], organizationIds: [], leadIds: [], dealIds: [deal.id] };
    await call(notes, admin, 'POST', '/notes', { contentHtml: '<p>first</p>', links });
    const pinned = (await call(notes, admin, 'POST', '/notes', { contentHtml: '<p>pinned</p>', pinned: true, links })).body;
    expect(pinned.contentText).toBe('pinned');
    for (const q of [{ dealId: deal.id }, { contactId: contact.id }] as Record<string, string>[]) expect((await call(notes, admin, 'GET', '/notes', undefined, q)).body.items[0].id).toBe(pinned.id);
    const c = await call(notes, rep, 'POST', `/notes/${pinned.id}/comments`, { content: 'nice' });
    expect(c.status).toBe(201);
    expect((await call(notes, admin, 'GET', `/notes/${pinned.id}/comments`)).body.items).toHaveLength(1);
    expect((await call(notes, admin, 'POST', '/notes', { contentHtml: 'x', links: { contactIds: [], organizationIds: [], leadIds: [], dealIds: [] } })).status).toBe(400);
  });
});

describe('insights', () => {
  it('counts reached once per contact, matches a hand count, and survives a replayed stream', async () => {
    const mk = async (n: string, ch: string | null) => (await call(contacts, admin, 'POST', '/contacts', { firstName: n, sourceChannelId: ch })).body;
    const p1 = await mk('Out1', channelId); const p2 = await mk('Out2', channelId); const p3 = await mk('Out3', null);
    for (const p of [p1, p2, p3]) { await call(insights, admin, 'POST', '/outreach-events', { contactId: p.id, kind: 'sent' }); await call(insights, admin, 'POST', '/outreach-events', { contactId: p.id, kind: 'sent' }); }
    await call(insights, admin, 'POST', '/outreach-events', { contactId: p1.id, kind: 'reply' });
    await call(insights, admin, 'POST', '/outreach-events', { contactId: p1.id, kind: 'reply' });
    const events = (await scanAll(tables.events)).map((e) => CrmEvent.parse(e)).sort((a, b) => a.at.localeCompare(b.at));
    for (const e of events) await runWithTenant(admin.user.tenantId, () => applyEvent(e));
    for (const e of events) await runWithTenant(admin.user.tenantId, () => applyEvent(e));
    const all = (await call(insights, admin, 'GET', '/insights/overview')).body;
                                                                                   
    expect(all.totals).toMatchObject({ reached: 3, replies: 1, responseRate: 33.3, meetingsBooked: 1, meetingsLast7Days: 1, meetingsLast30Days: 1 });
    expect(all.totals.leadsCreated).toBe(1);
    expect(all.totals.dealsCreated).toBeGreaterThanOrEqual(4);
    const li = (await call(insights, admin, 'GET', '/insights/overview', undefined, { channelId })).body;
    expect(li.totals).toMatchObject({ reached: 2, replies: 1, responseRate: 50 });
    const byPipeline = (await call(insights, admin, 'GET', '/insights/overview', undefined, { pipelineId: linkedin.id })).body;
    expect(byPipeline.totals.reached).toBe(3);
    expect(all.perChannel.find((c: any) => c.channel.name === 'LinkedIn')).toMatchObject({ reached: 2, replies: 1, responseRate: 50 });
    const byOwner = (await call(insights, admin, 'GET', '/insights/overview', undefined, { ownerId: rep.user.id })).body;
    expect(byOwner.totals.reached).toBe(0);
    expect(all.daily.at(-1)).toMatchObject({ reached: 3, replies: 1 });
    expect((await call(insights, admin, 'GET', '/insights/overview', undefined, { from: '2026-02-01', to: '2026-01-01' })).status).toBe(400);
  });
});

describe('projects board', () => {
  it('keeps credentials encrypted, reveals them only with permission, and logs the reveal', async () => {
    const col = (await call(projects, admin, 'POST', '/project-columns', { name: 'E-commerce' })).body;
    const col2 = (await call(projects, admin, 'POST', '/project-columns', { name: 'Healthcare' })).body;
    const created = await call(projects, admin, 'POST', '/projects', { title: 'Shop', columnId: col.id, looms: [{ title: 'Walkthrough', url: 'https://loom.com/share/1' }], credentials: [{ label: 'WP admin', username: 'root', secret: 's3cret!' }] });
    expect(created.status).toBe(201);
    expect(JSON.stringify(created.body)).not.toContain('secretCipher'); expect(JSON.stringify(created.body)).not.toContain('s3cret');
    const board = (await call(projects, rep, 'GET', '/project-board')).body;
    expect(board.columns.map((c: any) => c.name)).toEqual(['E-commerce', 'Healthcare']);
    expect(JSON.stringify(board)).not.toContain('secretCipher');
    const credId = created.body.credentials[0].id;
    expect((await call(projects, rep, 'POST', `/projects/${created.body.id}/credentials/${credId}/reveal`, {})).status).toBe(403);
    const revealed = await call(projects, admin, 'POST', `/projects/${created.body.id}/credentials/${credId}/reveal`, {});
    expect(revealed.body.secret).toBe('s3cret!');
    expect((await scanAll(tables.events)).filter((e) => e.type === 'credential_revealed')).toHaveLength(1);
                                                        
    const other = (await call(projects, admin, 'POST', '/projects', { title: 'Clinic', columnId: col2.id })).body;
    const moved = await call(projects, admin, 'POST', `/projects/${created.body.id}/move`, { columnId: col2.id, beforeId: other.id });
    expect(moved.body.columnId).toBe(col2.id);
    const after = (await call(projects, admin, 'GET', '/project-board')).body.columns;
    expect(after[1].cards.map((c: any) => c.title)).toEqual(['Shop', 'Clinic']);
    expect(after[0].cards).toHaveLength(0);
    expect((await call(projects, admin, 'DELETE', `/project-columns/${col2.id}`)).status).toBe(409);             
  });
});

describe('canvas', () => {
  it('opens in one call, saves batched changes, and rejects stale node versions', async () => {
    const folder = (await call(canvas, admin, 'POST', '/canvas-folders', { name: 'Sales instructions' })).body;
    const c = (await call(canvas, admin, 'POST', '/canvases', { title: 'Outreach playbook', folderId: folder.id, tags: ['instructions'] })).body;
    const [n1, n2] = [newId(), newId()];
    const saved = await call(canvas, admin, 'POST', `/canvases/${c.id}/changes`, {
      upsertNodes: [{ id: n1, type: 'text', x: 0, y: 0, markdown: '# Start' }, { id: n2, type: 'link', x: 300, y: 0, url: 'https://example.com' }],
      upsertEdges: [{ id: newId(), fromNodeId: n1, toNodeId: n2, fromSide: 'right', toSide: 'left' }],
    });
    expect(saved.status).toBe(200);
    const open = (await call(canvas, rep, 'GET', `/canvases/${c.id}`)).body;
    expect(open.nodes).toHaveLength(2); expect(open.edges).toHaveLength(1);
    const v0 = open.nodes.find((n: any) => n.id === n1).version;
    expect((await call(canvas, admin, 'POST', `/canvases/${c.id}/changes`, { upsertNodes: [{ id: n1, version: v0, x: 50 }] })).status).toBe(200);
    const stale = await call(canvas, admin, 'POST', `/canvases/${c.id}/changes`, { upsertNodes: [{ id: n1, version: v0, x: 99 }] });
    expect(stale.status).toBe(409); expect(stale.body.issues.staleNodeIds).toEqual([n1]);
    expect((await call(canvas, rep, 'POST', `/canvases/${c.id}/changes`, { upsertNodes: [] })).status).toBe(403);                           
    const del = await call(canvas, admin, 'POST', `/canvases/${c.id}/changes`, { deleteNodeIds: [n2] });
    expect(del.body.deletedEdgeIds).toHaveLength(1);                                
    expect((await call(canvas, admin, 'GET', '/canvases', undefined, { folderId: folder.id })).body.items.map((x: any) => x.title)).toEqual(['Outreach playbook']);
    expect((await call(canvas, admin, 'DELETE', `/canvas-folders/${folder.id}`)).status).toBe(409);
  });
});

describe('deleting an organization', () => {
  it('clears the organization from its contacts, leads, deals and activities and leaves other records alone', async () => {
    const org = (await call(contacts, admin, 'POST', '/organizations', { name: 'Closing Down Ltd' })).body;
    const keep = (await call(contacts, admin, 'POST', '/organizations', { name: 'Staying Ltd' })).body;
    const contact = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Ola', organizationId: org.id })).body;
    const lead = (await call(leads, admin, 'POST', '/leads', { title: 'Org lead', organizationId: org.id })).body;
    const deal = (await call(deals, admin, 'POST', '/deals', { title: 'Org deal', pipelineId: linkedin.id, stageId: stagesOf(linkedin)[0]!.id, organizationId: org.id })).body;
    const activity = (await call(activities, admin, 'POST', '/activities', { type: 'task', subject: 'Org task', dueDate: '2030-02-01', organizationId: org.id })).body;
    const otherLead = (await call(leads, admin, 'POST', '/leads', { title: 'Other lead', organizationId: keep.id })).body;
    expect(lead.organizationId).toBe(org.id);
    expect(deal.organizationId).toBe(org.id);
    expect(activity.organizationId).toBe(org.id);

    expect((await call(contacts, admin, 'DELETE', `/organizations/${org.id}`)).status).toBe(200);

    expect((await call(contacts, admin, 'GET', `/contacts/${contact.id}`)).body.organizationId).toBeNull();
    expect((await call(leads, admin, 'GET', `/leads/${lead.id}`)).body.organizationId).toBeNull();
    expect((await call(deals, admin, 'GET', `/deals/${deal.id}`)).body.organizationId).toBeNull();
    expect((await call(activities, admin, 'GET', `/activities/${activity.id}`)).body.organizationId).toBeNull();
    expect((await call(leads, admin, 'GET', `/leads/${otherLead.id}`)).body.organizationId).toBe(keep.id);
  });
});
