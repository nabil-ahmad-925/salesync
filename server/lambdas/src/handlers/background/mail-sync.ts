import { DraftsDue } from './due-drafts';
import { emailAccountRepo } from '../../shared/db/repos';
import { nowIso } from '../../shared/db/util';
import { mailProviderFor } from '../../shared/integrations';
import { ingestMessages } from '../../shared/domain/mail';

                                                                                                                     
export const handler = async (): Promise<{ accounts: number; messages: number; failed: number }> => {
  let messages = 0; let failed = 0;
  const accounts = (await emailAccountRepo.all('ACCT#EMAIL')).filter((a) => a.status !== 'disconnected');
  for (const account of accounts) {
    try {
      const provider = await mailProviderFor(account);
      const { messages: changes, nextCursor } = await provider.listChanges(account.syncCursor);
      messages += await ingestMessages(account, changes);
      await emailAccountRepo.update(account.id, { syncCursor: nextCursor || account.syncCursor, lastSyncAt: nowIso(), status: 'connected', statusMessage: null });
    } catch (err) {
      failed++;
      console.error('mail sync failed', account.id, err);
      await emailAccountRepo.update(account.id, { status: 'error', statusMessage: String((err as Error).message).slice(0, 300) }).catch(() => undefined);
    }
  }
  await DraftsDue();
  return { accounts: accounts.length, messages, failed };
};
