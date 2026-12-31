import { createHash } from 'node:crypto';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables, tableForEntityKey } from '../db/client';
import { orgRepo, contactRepo, threadRepo } from '../db/repos';
import { listChildIds, relPuts, relDelete, type Parent } from '../db/relations';
import { bump, transact, type TxItem } from '../db/tx';
import { nowIso } from '../db/util';
import { putObject } from '../services';
import { dealRepo } from '../db/repos';
import { emptyLinks, type RecordLinks } from '../types/primitives';
import type { EmailAccount } from '../types/accounts';
import type { EmailThread } from '../types/email';
import type { RemoteMessage } from '../integrations/types';
import { badRequest, HttpError } from '../http/errors';

const stableHistoryEventId = (providerMessageId: string, entityType: string, entityId: string): string =>
  createHash('sha256').update(`mail|${providerMessageId}|${entityType}|${entityId}`).digest('hex').slice(0, 26);

const isConflict = (err: unknown): boolean => err instanceof HttpError && err.code === 'conflict';

const get = async (PK: string) => (await doc.send(new GetCommand({ TableName: tableForEntityKey(PK), Key: { PK, SK: 'META' } }))).Item;

export const MAX_THREAD_LINKS = 25;
export const totalLinks = (l: RecordLinks): number => l.contactIds.length + l.organizationIds.length + l.leadIds.length + l.dealIds.length;
export const assertLinksWithinLimit = (l: RecordLinks, source: string): void => {
  const n = totalLinks(l);
  if (n > MAX_THREAD_LINKS) throw badRequest(`${source} has ${n} CRM links, over the ${MAX_THREAD_LINKS} per-thread limit`);
};

export interface ResolvedLinks { links: RecordLinks; truncated: boolean }

export async function resolveLinks(emails: string[], ownAddress: string): Promise<ResolvedLinks> {
  const found = emptyLinks();
  for (const email of new Set(emails.map((e) => e.toLowerCase()).filter((e) => e && e !== ownAddress.toLowerCase()))) {
    const hit = await get(`UNIQ#EMAIL#${email}`);
    const contact = hit ? await contactRepo.get(String(hit.linkedContactId)) : null;
    if (!contact) continue;
    found.contactIds.push(contact.id);
    if (contact.organizationId && (await orgRepo.get(contact.organizationId))) found.organizationIds.push(contact.organizationId);
    const dealIds = await listChildIds({ type: 'CONTACT', id: contact.id }, 'DEAL#', { limit: MAX_THREAD_LINKS });
    for (const d of await dealRepo.getMany(dealIds.items)) if (d.status === 'open') found.dealIds.push(d.id);
  }
  const sortedUniq = (xs: string[]) => [...new Set(xs)].sort();
  const all: RecordLinks = { contactIds: sortedUniq(found.contactIds), organizationIds: sortedUniq(found.organizationIds), leadIds: [], dealIds: sortedUniq(found.dealIds) };
  const capped = capLinks(all);
  return { links: capped, truncated: totalLinks(all) > totalLinks(capped) };
}
function capLinks(l: RecordLinks): RecordLinks {
  const budget = MAX_THREAD_LINKS;
  if (totalLinks(l) <= budget) return l;
  const out = emptyLinks();
  const categories: (keyof RecordLinks)[] = ['contactIds', 'dealIds', 'organizationIds', 'leadIds'];
  const cursors = Object.fromEntries(categories.map((k) => [k, 0])) as Record<keyof RecordLinks, number>;
  while (totalLinks(out) < budget) {
    let moved = false;
    for (const k of categories) {
      if (totalLinks(out) >= budget) break;
      if (cursors[k] < l[k].length) { out[k].push(l[k][cursors[k]]!); cursors[k]++; moved = true; }
    }
    if (!moved) break;
  }
  return out;
}
export const linkParents = (l: RecordLinks): Parent[] => [
  ...l.contactIds.map((id) => ({ type: 'CONTACT' as const, id })), ...l.organizationIds.map((id) => ({ type: 'ORG' as const, id })),
  ...l.leadIds.map((id) => ({ type: 'LEAD' as const, id })), ...l.dealIds.map((id) => ({ type: 'DEAL' as const, id })),
];
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
function mergeLinksWithinLimit(existing: RecordLinks, found: RecordLinks): { links: RecordLinks; truncated: boolean } {
  const base: RecordLinks = {
    contactIds: union(existing.contactIds, []), organizationIds: union(existing.organizationIds, []),
    leadIds: union(existing.leadIds, []), dealIds: union(existing.dealIds, []),
  };
  const headroom = MAX_THREAD_LINKS - totalLinks(base);
  const additions: RecordLinks = {
    contactIds: found.contactIds.filter((id) => !base.contactIds.includes(id)),
    organizationIds: found.organizationIds.filter((id) => !base.organizationIds.includes(id)),
    leadIds: found.leadIds.filter((id) => !base.leadIds.includes(id)),
    dealIds: found.dealIds.filter((id) => !base.dealIds.includes(id)),
  };
  if (headroom <= 0) return { links: base, truncated: totalLinks(additions) > 0 };
  if (totalLinks(additions) <= headroom) return { links: {
    contactIds: [...base.contactIds, ...additions.contactIds], organizationIds: [...base.organizationIds, ...additions.organizationIds],
    leadIds: [...base.leadIds, ...additions.leadIds], dealIds: [...base.dealIds, ...additions.dealIds],
  }, truncated: false };
  const trimmed = capLinks({ ...additions });
  while (totalLinks(trimmed) > headroom) {
    for (const k of ['leadIds', 'organizationIds', 'dealIds', 'contactIds'] as (keyof RecordLinks)[]) {
      if (trimmed[k].length) { trimmed[k].pop(); break; }
    }
  }
  return { links: {
    contactIds: [...base.contactIds, ...trimmed.contactIds], organizationIds: [...base.organizationIds, ...trimmed.organizationIds],
    leadIds: [...base.leadIds, ...trimmed.leadIds], dealIds: [...base.dealIds, ...trimmed.dealIds],
  }, truncated: true };
}

const TX_CHUNK = 98;
const PHASE_A_ATTEMPTS = 6;

interface PhaseAMarker { threadId: string; msgId: string; links: RecordLinks; dealCounterDeltas: Record<string, number>; relationships: Parent[] }

export class IngestRetryableError extends Error {
  constructor(message: string) { super(message); this.name = 'IngestRetryableError'; }
}

export async function ingestMessages(account: EmailAccount, messages: RemoteMessage[]): Promise<number> {
  let added = 0;
  for (const m of [...messages].sort((a, b) => a.sentAt.localeCompare(b.sentAt))) {
    if (await get(`MMAP#${account.id}#${m.providerMessageId}`)) continue;
    const mapKey = `TMAP#${account.id}#${m.providerThreadId}`;
    const markerKey = `MSGA#${account.id}#${m.providerMessageId}`;
    const participants = [m.from, ...m.to, ...m.cc].filter((a) => a.email);
    const { links: foundLinks, truncated: resolveTruncated } = await resolveLinks(participants.map((p) => p.email), account.address);
    const msgId = stableHistoryEventId(m.providerMessageId, 'msg', account.id);
    const bodyKey = `mail/${account.id}/${msgId}.html`;
    await putObject(bodyKey, m.bodyHtml);

    let plan: PhaseAMarker | undefined;
    for (let attempt = 0; attempt < PHASE_A_ATTEMPTS && !plan; attempt++) {
      const existingMarker = await get(markerKey);
      if (existingMarker) { plan = markerPlan(existingMarker); break; }
      const mapped = await get(mapKey);
      const thread = mapped ? await threadRepo.get(String(mapped.threadId)) : null;
      if (mapped && !thread) throw new IngestRetryableError(`thread ${String(mapped.threadId)} for ${m.providerThreadId} is mapped but unreadable`);
      const built = thread
        ? buildExistingThreadPhaseA(account, thread, m, participants, foundLinks, resolveTruncated, msgId, bodyKey)
        : buildNewThreadPhaseA(account, mapKey, m, participants, foundLinks, resolveTruncated, msgId, bodyKey);
      const marker: PhaseAMarker = { threadId: built.threadId, msgId, links: built.links, dealCounterDeltas: built.dealCounterDeltas, relationships: built.relationships };
      const markerPut: TxItem = { Put: { TableName: tables.emailMessages, Item: { PK: markerKey, SK: 'META', ...marker, entityType: 'MessageIngestPhaseA', schemaVersion: 1 }, ConditionExpression: 'attribute_not_exists(pk)' } };
      try {
        await transact([...built.items, markerPut]);
        plan = marker;
      } catch (err) {
        if (!isConflict(err)) throw err;
      }
    }
    if (!plan) throw new IngestRetryableError(`ingest of ${m.providerMessageId} lost the thread race ${PHASE_A_ATTEMPTS} times; will retry on next sync`);

    await runPhaseB(account, m, plan);

    await transact([
      { Put: { TableName: tables.emailMessages, Item: { PK: `MMAP#${account.id}#${m.providerMessageId}`, SK: 'META', messageId: msgId, entityType: 'MessageMap', schemaVersion: 1 }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ]).catch((err) => {
      if (isConflict(err)) return;
      throw err;
    });
    added++;
  }
  return added;
}

function markerPlan(item: Record<string, unknown>): PhaseAMarker {
  return { threadId: String(item.threadId), msgId: String(item.msgId), links: item.links as RecordLinks, dealCounterDeltas: (item.dealCounterDeltas ?? {}) as Record<string, number>, relationships: item.relationships as Parent[] };
}

interface BuiltPhaseA { threadId: string; links: RecordLinks; dealCounterDeltas: Record<string, number>; relationships: Parent[]; items: TxItem[] }

function buildNewThreadPhaseA(account: EmailAccount, mapKey: string, m: RemoteMessage, participants: RemoteMessage['from'][], foundLinks: RecordLinks, truncated: boolean, msgId: string, bodyKey: string): BuiltPhaseA {
  const now = nowIso();
  const threadId = stableHistoryEventId(m.providerThreadId, 'thr', account.id);
  const t: EmailThread = {
    id: threadId, accountId: account.id, providerThreadId: m.providerThreadId, subject: m.subject, snippet: m.snippet,
    participants: dedupeParticipants(participants), folder: 'inbox', isUnread: m.direction === 'inbound' && m.isUnread, messageCount: 1, lastMessageAt: m.sentAt, links: foundLinks,
    linksTruncated: truncated,
    ownerId: account.ownerId, createdAt: now, updatedAt: now, createdBy: account.ownerId, deletedAt: null,
  };
  return {
    threadId, links: foundLinks, dealCounterDeltas: Object.fromEntries(foundLinks.dealIds.map((d) => [d, 1])), relationships: linkParents(foundLinks),
    items: [
      threadRepo.buildPut(t),
      { Put: { TableName: tables.emailMessages, Item: { PK: mapKey, SK: 'META', threadId, entityType: 'ThreadMap', schemaVersion: 1 }, ConditionExpression: 'attribute_not_exists(pk)' } },
      buildMessagePut(account, threadId, msgId, bodyKey, m),
    ],
  };
}

function buildExistingThreadPhaseA(account: EmailAccount, thread: EmailThread, m: RemoteMessage, participants: RemoteMessage['from'][], foundLinks: RecordLinks, resolveTruncated: boolean, msgId: string, bodyKey: string): BuiltPhaseA {
  const merged = mergeLinksWithinLimit(thread.links, foundLinks);
  const links = merged.links;
  const known = linkParents(thread.links);
  const latest = m.sentAt > thread.lastMessageAt;
  const threadUpdate = threadRepo.buildUpdate(thread, {
    participants: dedupeParticipants([...thread.participants, ...participants]), messageCount: thread.messageCount + 1, links,
    linksTruncated: thread.linksTruncated || resolveTruncated || merged.truncated,
    ...(latest ? { lastMessageAt: m.sentAt, snippet: m.snippet } : {}),
    ...(m.direction === 'inbound' ? { isUnread: m.isUnread || thread.isUnread, folder: 'inbox' } : {}),
  }, { condition: { expr: 'attribute_not_exists(messageCount) OR messageCount = :curCount', values: { ':curCount': thread.messageCount } } }).item;
  return {
    threadId: thread.id, links,
    dealCounterDeltas: Object.fromEntries(links.dealIds.map((d) => [d, thread.links.dealIds.includes(d) ? 1 : thread.messageCount + 1])),
    relationships: linkParents(links).filter((p) => !known.some((q) => q.type === p.type && q.id === p.id)),
    items: [threadUpdate, buildMessagePut(account, thread.id, msgId, bodyKey, m)],
  };
}

async function runPhaseB(account: EmailAccount, m: RemoteMessage, plan: PhaseAMarker): Promise<void> {
  const eventType = m.direction === 'inbound' ? 'email_received' : 'email_sent';
  // Nothing from a private mailbox is written into a record's history, which teammates can read.
  const hidden = account.visibility === 'private' && !account.isShared;
  const mkEvent = (entityType: string, entityId: string): TxItem => ({
    Put: {
      TableName: tables.events,
      Item: {
        PK: `ENT#${entityType}#${entityId}`, SK: `${m.sentAt}#msg-${stableHistoryEventId(m.providerMessageId, entityType, entityId)}`,
        id: stableHistoryEventId(m.providerMessageId, entityType, entityId),
        at: m.sentAt, entityType, entityId, actorId: account.ownerId, ownerId: account.ownerId,
        type: eventType, channelId: null, pipelineId: null, changes: [],
        meta: { threadId: plan.threadId, subject: m.subject.slice(0, 200), mirror: true, providerMessageId: m.providerMessageId },
      },
    },
  });

  const stale = new Set<string>();
  for (const dealId of new Set([...plan.links.dealIds, ...Object.keys(plan.dealCounterDeltas)])) {
    if (!(await dealRepo.get(dealId))) stale.add(dealId);
  }
  for (const [dealId, delta] of Object.entries(plan.dealCounterDeltas)) {
    if (stale.has(dealId)) continue;
    let failedIndex = -1;
    try {
      await transact([
        { Put: {
          TableName: tables.deals,
          Item: { PK: `DEAL#${dealId}`, SK: `SEEN#MSG#${account.id}#${m.providerMessageId}`, entityType: 'DealMessageSeen', schemaVersion: 1 },
          ConditionExpression: 'attribute_not_exists(pk)',
        } },
        bump(`DEAL#${dealId}`, { emailMessagesCount: delta }),
      ], (idx) => { failedIndex = idx; return undefined; });
    } catch (err) {
      if (!isConflict(err)) throw err;
      if (failedIndex === 0) continue;
      if (!(await dealRepo.get(dealId))) { stale.add(dealId); continue; }
      throw new IngestRetryableError(`deal counter update failed for deal ${dealId} (item ${failedIndex}); message left retryable`);
    }
  }

  const puts: TxItem[] = [
    ...relPuts(`THREAD#${plan.threadId}`, plan.relationships.filter((p) => !(p.type === 'DEAL' && stale.has(p.id)))),
    ...(hidden ? [] : plan.links.contactIds).map((id) => mkEvent('contact', id)),
    ...(hidden ? [] : plan.links.dealIds).filter((id) => !stale.has(id)).map((id) => mkEvent('deal', id)),
    ...(hidden ? [] : plan.links.leadIds).map((id) => mkEvent('lead', id)),
  ];
  for (let i = 0; i < puts.length; i += TX_CHUNK) await transact(puts.slice(i, i + TX_CHUNK));

  if (stale.size) await removeStaleDealLinks(plan.threadId, stale);
}

async function removeStaleDealLinks(threadId: string, stale: Set<string>): Promise<void> {
  for (let attempt = 0; attempt < PHASE_A_ATTEMPTS; attempt++) {
    const thread = await threadRepo.get(threadId);
    if (!thread) return;
    const doomed = thread.links.dealIds.filter((d) => stale.has(d));
    if (!doomed.length) return;
    const links: RecordLinks = { ...thread.links, dealIds: thread.links.dealIds.filter((d) => !stale.has(d)) };
    const upd = threadRepo.buildUpdate(thread, { links }, { condition: { expr: 'updatedAt = :curUpdated', values: { ':curUpdated': thread.updatedAt } } }).item;
    try {
      await transact([upd, ...doomed.map((id) => relDelete(`THREAD#${threadId}`, { type: 'DEAL', id }))]);
      return;
    } catch (err) {
      if (!isConflict(err)) throw err;
    }
  }
  throw new IngestRetryableError(`could not remove stale deal links from thread ${threadId}; will retry`);
}
function buildMessagePut(account: EmailAccount, threadId: string, msgId: string, bodyKey: string, m: RemoteMessage): TxItem {
  return {
    Put: {
      TableName: tables.emailMessages,
      Item: {
        PK: `THREAD#${threadId}`, SK: `MSG#${m.sentAt}#${msgId}`, id: msgId, threadId, providerMessageId: m.providerMessageId, direction: m.direction, from: m.from, to: m.to, cc: m.cc, bcc: m.bcc,
        subject: m.subject, snippet: m.snippet, sentAt: m.sentAt, bodyS3Key: bodyKey, attachmentFileIds: [],
        ...(m.direction === 'outbound' ? { GSI4PK: `SENT#${account.id}`, GSI4SK: `${m.sentAt}#${msgId}` } : {}), entityType: 'EmailMessage', schemaVersion: 1,
      },
    },
  };
}
function dedupeParticipants(ps: { name?: string; email: string }[]) {
  const seen = new Map<string, { name?: string; email: string }>();
  for (const p of ps) { const k = p.email.toLowerCase(); if (!seen.has(k) || (!seen.get(k)!.name && p.name)) seen.set(k, { ...p, email: k }); }
  return [...seen.values()];
}
