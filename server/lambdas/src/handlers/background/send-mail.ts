import type { SQSEvent } from 'aws-lambda';
import { draftRepo, emailAccountRepo } from '../../shared/db/repos';
import { transact } from '../../shared/db/tx';
import { mailProviderFor } from '../../shared/integrations';
import { eventItem } from '../../shared/db/tx';
import { ingestMessages } from '../../shared/domain/mail';
import { nowIso } from '../../shared/db/util';
import { runWithTenant } from '../../shared/db/tenant-context';

   
                                                                                               
                                                                                    
   
export const handler = async (event: SQSEvent): Promise<void> => {
  for (const record of event.Records) {
    const { draftId, tenantId } = JSON.parse(record.body) as { draftId: string; tenantId: string };
    await runWithTenant(tenantId, async () => {
    const draft = await draftRepo.get(draftId);
    if (!draft || draft.status !== 'queued') return;
    await draftRepo.update(draft.id, { status: 'sending' });
    try {
      const account = await emailAccountRepo.require(draft.accountId, 'mailbox');
      const provider = await mailProviderFor(account);
      const sent = await provider.send({ from: account.address, to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, bodyHtml: draft.bodyHtml });
      if (sent.providerMessageId && sent.providerThreadId) {
                                                                                                                   
        await ingestMessages(account, [{ providerMessageId: sent.providerMessageId, providerThreadId: sent.providerThreadId, direction: 'outbound', from: { email: account.address }, to: draft.to.map((email) => ({ email })), cc: draft.cc.map((email) => ({ email })), bcc: draft.bcc.map((email) => ({ email })), subject: draft.subject, snippet: draft.subject, sentAt: nowIso(), bodyHtml: draft.bodyHtml, isUnread: false }]).catch((e) => console.error('ingest sent failed', e));
      }
      await transact([
        draftRepo.buildSoftDelete(draft),
        ...draft.links.contactIds.map((id) => eventItem({ entityType: 'contact', entityId: id, actorId: draft.authorId, type: 'email_sent', ownerId: draft.authorId, meta: { subject: draft.subject.slice(0, 200), mirror: true } })),
      ]);
    } catch (err) {
      console.error('send failed', draftId, err);
      await draftRepo.update(draft.id, { status: 'failed', error: String((err as Error).message).slice(0, 300) }).catch(() => undefined);
    }
    });
  }
};
