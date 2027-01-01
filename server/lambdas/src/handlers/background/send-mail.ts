import { createHash } from 'node:crypto';
import type { SQSEvent } from 'aws-lambda';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../../shared/db/client';
import { draftRepo, emailAccountRepo, userRepo } from '../../shared/db/repos';
import { transact, type TxItem } from '../../shared/db/tx';
import { mailProviderFor } from '../../shared/integrations';
import { ingestMessages } from '../../shared/domain/mail';
import { nowIso } from '../../shared/db/util';
import { runWithTenant } from '../../shared/db/tenant-context';
import type { EmailDraft } from '../../shared/types/email';

const stableEventId = (draftId: string, entityType: string, entityId: string): string =>
  createHash('sha256').update(`send|${draftId}|${entityType}|${entityId}`).digest('hex').slice(0, 26);

const SQS_VISIBILITY_SECONDS = 180;
const LEASE_MS = SQS_VISIBILITY_SECONDS * 1000;

export async function claim(draftId: string): Promise<EmailDraft | null> {
  const existing = await draftRepo.get(draftId);
  if (!existing) return null;
  if (existing.status !== 'queued' && existing.status !== 'sending') return null;
  const now = nowIso();
  const staleBefore = new Date(Date.now() - LEASE_MS).toISOString();
  const pinStarted = existing.sendStartedAt == null;
  try {
    const res = await doc.send(new UpdateCommand({
      TableName: tables.emailDrafts,
      Key: { PK: `DRAFT#${draftId}`, SK: 'META' },
      UpdateExpression: pinStarted
        ? 'SET #status = :sending, sendLeaseAt = :now, sendStartedAt = :now, updatedAt = :now'
        : 'SET #status = :sending, sendLeaseAt = :now, updatedAt = :now',
      ConditionExpression: '#status = :queued OR (#status = :sending AND (attribute_not_exists(sendLeaseAt) OR sendLeaseAt < :staleBefore))',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':queued': 'queued', ':sending': 'sending', ':now': now, ':staleBefore': staleBefore },
      ReturnValues: 'ALL_NEW',
    }));
    return res.Attributes ? draftRepo.parse(res.Attributes) : null;
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return null;
    throw err;
  }
}

export const handler = async (event: SQSEvent): Promise<void> => {
  for (const record of event.Records) {
    const { draftId, tenantId } = JSON.parse(record.body) as { draftId: string; tenantId: string };
    await runWithTenant(tenantId, async () => {
      const draft = await claim(draftId);
      if (!draft) return;
      try {
        const account = await emailAccountRepo.require(draft.accountId, 'mailbox');
        const provider = await mailProviderFor(account);
        const author = await userRepo.get(draft.authorId).catch(() => null);
        const sent = await provider.send({ from: account.address, fromName: author?.name, to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, bodyHtml: draft.bodyHtml });
        if (sent.providerMessageId && sent.providerThreadId) {
          await ingestMessages(account, [{ providerMessageId: sent.providerMessageId, providerThreadId: sent.providerThreadId, direction: 'outbound', from: { email: account.address }, to: draft.to.map((email) => ({ email })), cc: draft.cc.map((email) => ({ email })), bcc: draft.bcc.map((email) => ({ email })), subject: draft.subject, snippet: draft.subject, sentAt: nowIso(), bodyHtml: draft.bodyHtml, isUnread: false }]).catch((e) => console.error('ingest sent failed', e));
        }
        const at = draft.sendStartedAt ?? nowIso();
        const manualHistoryTargets: [string, string[]][] = [['contact', draft.links.contactIds], ['deal', draft.links.dealIds], ['lead', draft.links.leadIds]];
        const historyEvents: TxItem[] = manualHistoryTargets.flatMap(([entityType, ids]) => ids.map((entityId) => ({
          Put: {
            TableName: tables.events,
            Item: {
              PK: `ENT#${entityType}#${entityId}`, SK: `${at}#send-${draft.id}-${entityType}-${entityId}`,
              id: stableEventId(draft.id, entityType, entityId),
              at, entityType, entityId, actorId: draft.authorId, ownerId: draft.authorId,
              type: 'email_sent', channelId: null, pipelineId: null, changes: [],
              meta: { subject: draft.subject.slice(0, 200), mirror: true, draftId: draft.id },
            },
          },
        })));
        await transact([draftRepo.buildSoftDelete(draft), ...historyEvents]);
      } catch (err) {
        console.error('send failed', draftId, err);
        await draftRepo.update(draft.id, { status: 'failed', error: String((err as Error).message).slice(0, 300) }).catch(() => undefined);
      }
    });
  }
};
