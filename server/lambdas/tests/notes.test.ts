import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/shared/services', async () => (await import('./mock-services')).makeServicesMock());
import { call, createTables, dropTables, makeUser, type TestUser } from './helpers';
import { handler as notes } from '../src/handlers/notes';
import { handler as contacts } from '../src/handlers/contacts';

let admin: TestUser;
let rep: TestUser;
let rep2: TestUser;
let viewer: TestUser;
let contactId: string;
const GHOST = '0'.repeat(26);
const links = (o: Partial<Record<'contactIds' | 'organizationIds' | 'leadIds' | 'dealIds', string[]>> = {}) => ({ contactIds: [], organizationIds: [], leadIds: [], dealIds: [], ...o });

beforeAll(async () => {
  await createTables();
  admin = await makeUser('admin');
  rep = await makeUser('rep');
  rep2 = await makeUser('rep');
  viewer = await makeUser('viewer');
  contactId = (await call(contacts, admin, 'POST', '/contacts', { firstName: 'Note target' })).body.id;
});
afterAll(dropTables);

const mkNote = async (as = admin, extra: Record<string, unknown> = {}) =>
  (await call(notes, as, 'POST', '/notes', { contentHtml: '<p>hi</p>', links: links({ contactIds: [contactId] }), ...extra })).body;
const tenantKey = (tail = '01ARZ3NDEKTSV4RRFFQ69G5FAV/a.pdf') => `files/test-tenant/${tail}`;

describe('notes: input hardening', () => {
  it('rejects blank content on create and update', async () => {
    const l = links({ contactIds: [contactId] });
    expect((await call(notes, admin, 'POST', '/notes', { contentHtml: '   \n ', links: l })).status).toBe(400);
    expect((await call(notes, admin, 'POST', '/notes', { contentHtml: '', links: l })).status).toBe(400);
    const n = await mkNote();
    expect((await call(notes, admin, 'PATCH', `/notes/${n.id}`, { contentHtml: '  ' })).status).toBe(400);
  });
  it('rejects links to records that do not exist and malformed ids', async () => {
    expect((await call(notes, admin, 'POST', '/notes', { contentHtml: 'x', links: links({ contactIds: [GHOST] }) })).status).toBe(404);
    expect((await call(notes, admin, 'POST', '/notes', { contentHtml: 'x', links: links({ dealIds: [GHOST] }) })).status).toBe(404);
    expect((await call(notes, admin, 'POST', '/notes', { contentHtml: 'x', links: links({ contactIds: ['nope'] }) })).status).toBe(400);
    const n = await mkNote();
    expect((await call(notes, admin, 'PATCH', `/notes/${n.id}`, { links: links({ leadIds: [GHOST] }) })).status).toBe(404);
  });
  it('dedupes repeated link ids and bounds the number of links', async () => {
    const n = await mkNote(admin, { links: links({ contactIds: [contactId, contactId] }) });
    expect(n.links.contactIds).toEqual([contactId]);
    const many = Array.from({ length: 51 }, (_, i) => String(i).padStart(26, '0'));
    expect((await call(notes, admin, 'POST', '/notes', { contentHtml: 'x', links: links({ contactIds: many }) })).status).toBe(400);
  });
  it('a note cannot be unlinked from everything by an update', async () => {
    const n = await mkNote();
    expect((await call(notes, admin, 'PATCH', `/notes/${n.id}`, { links: links() })).status).toBe(400);
    expect((await call(notes, admin, 'GET', '/notes', undefined, { contactId })).body.items.map((x: { id: string }) => x.id)).toContain(n.id);
  });
  it('malformed ids are 404 (path) or 400 (query), never 500', async () => {
    const huge = 'a'.repeat(3000);
    for (const [m, p] of [['PATCH', `/notes/${huge}`], ['DELETE', `/notes/${huge}`], ['GET', `/notes/${huge}/comments`], ['POST', `/notes/${huge}/comments`], ['DELETE', `/files/${huge}`], ['GET', `/files/${huge}/download-url`]] as const) {
      expect((await call(notes, admin, m, p, m === 'GET' || m === 'DELETE' ? undefined : { contentHtml: 'x', content: 'x' })).status, `${m} ${p.slice(0, 20)}`).toBe(404);
    }
    expect((await call(notes, admin, 'GET', '/notes', undefined, { contactId: huge })).status).toBe(400);
    expect((await call(notes, admin, 'GET', '/files', undefined, { contactId: huge })).status).toBe(400);
    expect((await call(notes, admin, 'GET', '/history', undefined, { entityType: 'contact', entityId: huge })).status).toBe(400);
    expect((await call(notes, admin, 'GET', '/history', undefined, { entityType: 'bad type!', entityId: contactId })).status).toBe(400);
  });
  it('comments need a note that exists and cannot be blank', async () => {
    expect((await call(notes, admin, 'GET', `/notes/${GHOST}/comments`)).status).toBe(404);
    const n = await mkNote();
    expect((await call(notes, admin, 'POST', `/notes/${n.id}/comments`, { content: '   ' })).status).toBe(400);
    expect((await call(notes, admin, 'POST', `/notes/${n.id}/comments`, { content: 'ok' })).status).toBe(201);
    await call(notes, admin, 'DELETE', `/notes/${n.id}`);
    expect((await call(notes, admin, 'GET', `/notes/${n.id}/comments`)).status).toBe(404);
  });
});

describe('notes: owner-only edit', () => {
  it('only the author (or someone who may delete any note) can edit a note', async () => {
    const n = await mkNote(rep);
    expect((await call(notes, rep2, 'PATCH', `/notes/${n.id}`, { pinned: true })).status).toBe(403);
    expect((await call(notes, viewer, 'PATCH', `/notes/${n.id}`, { pinned: true })).status).toBe(403);
    expect((await call(notes, rep, 'PATCH', `/notes/${n.id}`, { pinned: true })).status).toBe(200);
    expect((await call(notes, admin, 'PATCH', `/notes/${n.id}`, { pinned: false })).status).toBe(200);
  });
});

describe('files: keys and links', () => {
  it('upload-url keys are scoped to the tenant', async () => {
    const r = await call(notes, rep, 'POST', '/files/upload-url', { name: 'a b.pdf', mimeType: 'application/pdf', sizeBytes: 10 });
    expect(r.status).toBe(200);
    expect(r.body.s3Key).toMatch(/^files\/test-tenant\/[0-9A-Z]{26}\/a b\.pdf$/);
  });
  it('register accepts a key from upload-url and rejects foreign or malformed keys', async () => {
    const up = (await call(notes, rep, 'POST', '/files/upload-url', { name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10 })).body;
    const base = { name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, links: links({ contactIds: [contactId] }) };
    expect((await call(notes, rep, 'POST', '/files', { ...base, s3Key: up.s3Key })).status).toBe(201);
    expect((await call(notes, rep, 'POST', '/files', { ...base, s3Key: up.s3Key })).status).toBe(409);   // same upload twice
    for (const k of ['files/other-tenant/01ARZ3NDEKTSV4RRFFQ69G5FAV/a.pdf', 'files/x/a.txt', 'notfiles/a', tenantKey('../../etc/passwd'), tenantKey('short/a.pdf'), tenantKey('01ARZ3NDEKTSV4RRFFQ69G5FAV/')]) {
      expect((await call(notes, rep, 'POST', '/files', { ...base, s3Key: k })).status, k).toBe(400);
    }
  });
  it('register rejects missing linked records, canvas and project, and control characters in names', async () => {
    const key = tenantKey();
    const base = { name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, s3Key: key };
    expect((await call(notes, rep, 'POST', '/files', { ...base, links: links({ contactIds: [GHOST] }) })).status).toBe(404);
    expect((await call(notes, rep, 'POST', '/files', { ...base, canvasId: GHOST })).status).toBe(404);
    expect((await call(notes, rep, 'POST', '/files', { ...base, projectId: GHOST })).status).toBe(404);
    expect((await call(notes, rep, 'POST', '/files', { ...base, links: links({ contactIds: [contactId] }), name: 'a\r\nb.pdf' })).status).toBe(400);
    expect((await call(notes, rep, 'POST', '/files', { ...base, links: links({ contactIds: [contactId] }), name: '   ' })).status).toBe(400);
    expect((await call(notes, rep, 'POST', '/files/upload-url', { name: 'a\nb', mimeType: 'application/pdf', sizeBytes: 1 })).status).toBe(400);
  });
  it('a deal-linked file can be listed, and only the uploader or a manager can delete it', async () => {
    const up = (await call(notes, rep, 'POST', '/files/upload-url', { name: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 10 })).body;
    const f = (await call(notes, rep, 'POST', '/files', { name: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 10, s3Key: up.s3Key, links: links({ contactIds: [contactId] }) })).body;
    expect((await call(notes, viewer, 'GET', '/files', undefined, { contactId })).body.items.map((x: { id: string }) => x.id)).toContain(f.id);
    expect((await call(notes, rep2, 'DELETE', `/files/${f.id}`)).status).toBe(403);
    expect((await call(notes, viewer, 'DELETE', `/files/${f.id}`)).status).toBe(403);
    expect((await call(notes, rep, 'DELETE', `/files/${f.id}`)).status).toBe(200);
    expect((await call(notes, admin, 'GET', `/files/${f.id}/download-url`)).status).toBe(404);
  });
});
