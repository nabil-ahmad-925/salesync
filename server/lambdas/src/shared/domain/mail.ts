import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables, tableForEntityKey } from '../db/client';
import { orgRepo, contactRepo, threadRepo } from '../db/repos';
import { listChildIds, relPuts, type Parent } from '../db/relations';
import { bump, eventItem, transact, type TxItem } from '../db/tx';
import { newId, nowIso } from '../db/util';
import { putObject } from '../services';
import { dealRepo } from '../db/repos';
import { emptyLinks, type RecordLinks } from '../types/primitives';
import type { EmailAccount } from '../types/accounts';
import type { EmailThread } from '../types/email';
import type { RemoteMessage } from '../integrations/types';

const get = async (PK: string) => (await doc.send(new GetCommand({ TableName: tableForEntityKey(PK), Key: { PK, SK: 'META' } }))).Item;

                                                                                                                  
export async function resolveLinks(emails: string[], ownAddress: string): Promise<RecordLinks> {
  const links = emptyLinks();
  for (const email of new Set(emails.map((e) => e.toLowerCase()).filter((e) => e && e !== ownAddress.toLowerCase()))) {
    const hit = await get(`UNIQ#EMAIL#${email}`);
    const contact = hit ? await contactRepo.get(String(hit.contactId)) : null;
    if (!contact) continue;
    links.contactIds.push(contact.id);
    if (contact.organizationId && (await orgRepo.get(contact.organizationId))) links.organizationIds.push(contact.organizationId);
    const dealIds = await listChildIds({ type: 'CONTACT', id: contact.id }, 'DEAL#', { limit: 25 });
    for (const d of await dealRepo.getMany(dealIds.items)) if (d.status === 'open') links.dealIds.push(d.id);
  }
  const uniq = (xs: string[]) => [...new Set(xs)];
  return { contactIds: uniq(links.contactIds), organizationIds: uniq(links.organizationIds), leadIds: [], dealIds: uniq(links.dealIds) };
}
export const linkParents = (l: RecordLinks): Parent[] => [
  ...l.contactIds.map((id) => ({ type: 'CONTACT' as const, id })), ...l.organizationIds.map((id) => ({ type: 'ORG' as const, id })),
  ...l.leadIds.map((id) => ({ type: 'LEAD' as const, id })), ...l.dealIds.map((id) => ({ type: 'DEAL' as const, id })),
];
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

                                                                                                                           
export async function ingestMessages(account: EmailAccount, messages: RemoteMessage[]): Promise<number> {
  let added = 0;
  for (const m of [...messages].sort((a, b) => a.sentAt.localeCompare(b.sentAt))) {
    if (await get(`MMAP#${account.id}#${m.providerMessageId}`)) continue;
    const mapKey = `TMAP#${account.id}#${m.providerThreadId}`;
    const mapped = await get(mapKey);
    let thread = mapped ? await threadRepo.get(String(mapped.threadId)) : null;
    const participants = [m.from, ...m.to, ...m.cc].filter((a) => a.email);
    const found = await resolveLinks(participants.map((p) => p.email), account.address);
    const msgId = newId();
    const bodyKey = `mail/${account.id}/${msgId}.html`;
    await putObject(bodyKey, m.bodyHtml);
    const items: TxItem[] = [
      { Put: { TableName: tables.emailMessages, Item: { PK: `MMAP#${account.id}#${m.providerMessageId}`, SK: 'META', messageId: msgId, entityType: 'MessageMap', schemaVersion: 1 }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ];
    let links: RecordLinks; let newlyLinkedDeals: string[] = []; let threadId: string; let messageCount: number;
    if (!thread) {
      const now = nowIso();
      threadId = newId(); links = found; messageCount = 1; newlyLinkedDeals = found.dealIds;
      const t: EmailThread = {
        id: threadId, accountId: account.id, providerThreadId: m.providerThreadId, subject: m.subject, snippet: m.snippet,
        participants: dedupeParticipants(participants), folder: 'inbox', isUnread: m.direction === 'inbound' && m.isUnread, messageCount, lastMessageAt: m.sentAt, links,
        ownerId: account.ownerId, createdAt: now, updatedAt: now, createdBy: account.ownerId, deletedAt: null,
      };
      items.push(threadRepo.buildPut(t), { Put: { TableName: tables.emailMessages, Item: { PK: mapKey, SK: 'META', threadId, entityType: 'ThreadMap', schemaVersion: 1 }, ConditionExpression: 'attribute_not_exists(pk)' } }, ...relPuts(`THREAD#${threadId}`, linkParents(links)));
    } else {
      threadId = thread.id; messageCount = thread.messageCount + 1;
      links = { contactIds: union(thread.links.contactIds, found.contactIds), organizationIds: union(thread.links.organizationIds, found.organizationIds), leadIds: thread.links.leadIds, dealIds: union(thread.links.dealIds, found.dealIds) };
      newlyLinkedDeals = links.dealIds.filter((d) => !thread!.links.dealIds.includes(d));
      const newParents = linkParents(links).filter((p) => !linkParents(thread!.links).some((q) => q.type === p.type && q.id === p.id));
      const latest = m.sentAt > thread.lastMessageAt;
      const { item } = threadRepo.buildUpdate(thread, {
        participants: dedupeParticipants([...thread.participants, ...participants]), messageCount, links,
        ...(latest ? { lastMessageAt: m.sentAt, snippet: m.snippet } : {}),
        ...(m.direction === 'inbound' ? { isUnread: m.isUnread || thread.isUnread, folder: 'inbox' } : {}),
      });
      items.push(item, ...relPuts(`THREAD#${threadId}`, newParents));
    }
    items.push({
      Put: {
        TableName: tables.emailMessages,
        Item: {
          PK: `THREAD#${threadId}`, SK: `MSG#${m.sentAt}#${msgId}`, id: msgId, threadId, providerMessageId: m.providerMessageId, direction: m.direction, from: m.from, to: m.to, cc: m.cc, bcc: m.bcc,
          subject: m.subject, snippet: m.snippet, sentAt: m.sentAt, bodyS3Key: bodyKey, attachmentFileIds: [],
          ...(m.direction === 'outbound' ? { GSI4PK: `SENT#${account.id}`, GSI4SK: `${m.sentAt}#${msgId}` } : {}), entityType: 'EmailMessage', schemaVersion: 1,
        },
      },
    });
                                                                                                        
    for (const dealId of links.dealIds) items.push(bump(`DEAL#${dealId}`, { emailMessagesCount: newlyLinkedDeals.includes(dealId) ? messageCount : 1 }));
    for (const contactId of links.contactIds) {
      items.push(eventItem({ entityType: 'contact', entityId: contactId, actorId: account.ownerId, type: m.direction === 'inbound' ? 'email_received' : 'email_sent', ownerId: account.ownerId, at: m.sentAt, meta: { threadId, subject: m.subject.slice(0, 200), mirror: true } }));
    }
    await transact(items.slice(0, 100));
    added++;
  }
  return added;
}
function dedupeParticipants(ps: { name?: string; email: string }[]) {
  const seen = new Map<string, { name?: string; email: string }>();
  for (const p of ps) { const k = p.email.toLowerCase(); if (!seen.has(k) || (!seen.get(k)!.name && p.name)) seen.set(k, { ...p, email: k }); }
  return [...seen.values()];
}
