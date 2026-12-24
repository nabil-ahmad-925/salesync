import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../db/client';
import { orgRepo, contactRepo, searchPk } from '../db/repos';
import { relPuts, syncRelations, relDelete } from '../db/relations';
import { bump, diffChanges, eventItem, transact, type TxItem } from '../db/tx';
import { newId, nowIso, normalize } from '../db/util';
import { duplicate, notFound } from '../http/errors';
import type { ContactPoint } from '../types/primitives';
import type { CreateContactInput, Contact, UpdateContactInput } from '../types/contact';
import type { Organization } from '../types/organization';

export const contactName = (first: string, last?: string) => `${first.trim()} ${(last ?? '').trim()}`.trim();

                                                                               
export function cleanPoints(points: ContactPoint[], lower = false): ContactPoint[] {
  const seen = new Set<string>();
  const out = points
    .map((p) => ({ ...p, value: lower ? p.value.trim().toLowerCase() : p.value.trim() }))
    .filter((p) => p.value && !seen.has(p.value.toLowerCase()) && seen.add(p.value.toLowerCase()));
  if (out.length && !out.some((p) => p.primary)) out[0] = { ...out[0]!, primary: true };
  let seenPrimary = false;
  return out.map((p) => { if (p.primary && seenPrimary) return { ...p, primary: false }; seenPrimary ||= p.primary; return p; });
}

const uniqKey = (email: string) => ({ PK: `UNIQ#EMAIL#${email.toLowerCase()}`, SK: 'META' });
const uniqPut = (email: string, contactId: string): TxItem => ({
  Put: {
    TableName: tables.contacts, Item: { ...uniqKey(email), linkedContactId: contactId, entityType: 'Unique', schemaVersion: 1 },
    ConditionExpression: 'attribute_not_exists(pk) OR linkedContactId = :p', ExpressionAttributeValues: { ':p': contactId },
  },
});
const uniqDelete = (email: string): TxItem => ({ Delete: { TableName: tables.contacts, Key: uniqKey(email) } });

export async function findContactIdByEmail(email: string): Promise<string | null> {
  const res = await doc.send(new GetCommand({ TableName: tables.contacts, Key: uniqKey(email) }));
  return (res.Item?.linkedContactId as string | undefined) ?? null;
}

export async function createContact(input: CreateContactInput, actorId: string): Promise<Contact> {
  const now = nowIso();
  const emails = cleanPoints(input.emails ?? [], true);
  const org = input.organizationId ? await orgRepo.get(input.organizationId) : null;
  if (input.organizationId && !org) throw notFound('organization');
  const contact: Contact = {
    id: newId(), firstName: input.firstName, lastName: input.lastName ?? '', name: contactName(input.firstName, input.lastName), role: input.role ?? '',
    ownerId: input.ownerId ?? actorId, followerIds: input.followerIds ?? [], labelIds: input.labelIds ?? [],
    emails, phones: cleanPoints(input.phones ?? []), organizationId: input.organizationId ?? null,
    statusId: input.statusId ?? null, sourceChannelId: input.sourceChannelId ?? null, linkedinUrl: input.linkedinUrl ?? null,
    firstReachedAt: null, repliedAt: null, openDealsCount: 0, closedDealsCount: 0,
    totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null, nextActivityAt: null,
    createdAt: now, updatedAt: now, createdBy: actorId, deletedAt: null,
  };
  const items: TxItem[] = [contactRepo.buildPut(contact), ...emails.map((e) => uniqPut(e.value, contact.id))];
  const uniqStart = 1;
  if (org) items.push(...relPuts(`CONTACT#${contact.id}`, [{ type: 'ORG', id: org.id }]), bump(`ORG#${org.id}`, { contactsCount: 1 }));
  items.push(eventItem({ entityType: 'contact', entityId: contact.id, actorId, type: 'created', channelId: contact.sourceChannelId, ownerId: contact.ownerId, meta: { name: contact.name } }));
  await transact(items, (i) => (i >= uniqStart && i < uniqStart + emails.length ? duplicate(`A contact with the email ${emails[i - uniqStart]!.value} already exists`) : undefined));
  return contact;
}

export async function updateContact(id: string, patch: UpdateContactInput, actorId: string): Promise<Contact> {
  const existing = await contactRepo.require(id, 'contact');
  const next: Record<string, unknown> = { ...patch };
  if (patch.emails) next.emails = cleanPoints(patch.emails, true);
  if (patch.phones) next.phones = cleanPoints(patch.phones);
  if (patch.firstName !== undefined || patch.lastName !== undefined) {
    next.name = contactName(patch.firstName ?? existing.firstName, patch.lastName ?? existing.lastName);
  }
  const org = patch.organizationId ? await orgRepo.get(patch.organizationId) : null;
  if (patch.organizationId && !org) throw notFound('organization');

  const { item, next: updated } = contactRepo.buildUpdate(existing, next);
  const items: TxItem[] = [item];
  let uniqStart = -1;
  let newEmails: string[] = [];
  if (patch.emails) {
    const before = new Set(existing.emails.map((e) => e.value));
    newEmails = updated.emails.map((e) => e.value);
    const after = new Set(newEmails);
    uniqStart = items.length;
    items.push(...newEmails.filter((e) => !before.has(e)).map((e) => uniqPut(e, id)));
    newEmails = newEmails.filter((e) => !before.has(e));
    items.push(...[...before].filter((e) => !after.has(e)).map(uniqDelete));
  }
  if (patch.organizationId !== undefined && patch.organizationId !== existing.organizationId) {
    items.push(...(await syncRelations(`CONTACT#${id}`, updated.organizationId ? [{ type: 'ORG', id: updated.organizationId }] : [])));
    if (existing.organizationId) items.push(bump(`ORG#${existing.organizationId}`, { contactsCount: -1 }));
    if (updated.organizationId) items.push(bump(`ORG#${updated.organizationId}`, { contactsCount: 1 }));
  }
  const changes = diffChanges(existing, updated, ['firstName', 'lastName', 'ownerId', 'labelIds', 'emails', 'phones', 'organizationId', 'statusId', 'sourceChannelId', 'linkedinUrl']);
  if (changes.length) {
    items.push(eventItem({ entityType: 'contact', entityId: id, actorId, type: 'updated', channelId: updated.sourceChannelId, ownerId: updated.ownerId, changes }));
  }
  if (existing.statusId !== updated.statusId) {
    items.push(eventItem({ entityType: 'contact', entityId: id, actorId, type: 'status_changed', channelId: updated.sourceChannelId, ownerId: updated.ownerId, changes: [{ field: 'statusId', from: existing.statusId, to: updated.statusId }] }));
  }
  await transact(items, (i) => (uniqStart >= 0 && i >= uniqStart && i < uniqStart + newEmails.length ? duplicate(`A contact with the email ${newEmails[i - uniqStart]} already exists`) : undefined));
  return updated;
}

export async function deleteContact(contact: Contact, actorId: string): Promise<void> {
  const items: TxItem[] = [contactRepo.buildSoftDelete(contact), ...contact.emails.map((e) => uniqDelete(e.value))];
  if (contact.organizationId) items.push(relDelete(`CONTACT#${contact.id}`, { type: 'ORG', id: contact.organizationId }), bump(`ORG#${contact.organizationId}`, { contactsCount: -1 }));
  items.push(eventItem({ entityType: 'contact', entityId: contact.id, actorId, type: 'deleted', ownerId: contact.ownerId, channelId: contact.sourceChannelId, meta: { name: contact.name } }));
  await transact(items);
}

                                                                                                                
export async function getOrCreateOrg(name: string, actorId: string, ownerId = actorId): Promise<Organization> {
  const n = normalize(name);
  const found = await orgRepo.query({ index: 'GSI5', pk: searchPk('ORG', n), skBegins: `${n}#`, limit: 1 });
  if (found.items[0]) return found.items[0];
  const now = nowIso();
  const org: Organization = {
    id: newId(), name: name.trim(), ownerId, followerIds: [], labelIds: [], address: null, website: null, linkedinUrl: null,
    industryId: null, annualRevenue: null, numberOfEmployees: null, contactsCount: 0, openDealsCount: 0, closedDealsCount: 0,
    totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null, nextActivityAt: null,
    createdAt: now, updatedAt: now, createdBy: actorId, deletedAt: null,
  };
  await transact([orgRepo.buildPut(org), eventItem({ entityType: 'organization', entityId: org.id, actorId, type: 'created', ownerId, meta: { name: org.name } })]);
  return org;
}

export async function listAllContactsIdsByRel(orgId: string) {
  const res = await doc.send(new QueryCommand({ TableName: tables.relationships, IndexName: 'GSI3', KeyConditionExpression: 'GSI3PK = :p AND begins_with(GSI3SK, :c)', ExpressionAttributeValues: { ':p': `REL#ORG#${orgId}`, ':c': 'CONTACT#' } }));
  return (res.Items ?? []).map((i) => String(i.GSI3SK).split('#')[1] as string);
}
