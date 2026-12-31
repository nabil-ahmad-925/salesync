import { DraftsDue } from './due-drafts';
import { emailAccountRepo } from '../../shared/db/repos';
import { nowIso } from '../../shared/db/util';
import { mailProviderFor } from '../../shared/integrations';
import { ingestMessages } from '../../shared/domain/mail';
import { runWithTenant } from '../../shared/db/tenant-context';

                                                                                                                     
export const handler = async (): Promise<{ accounts: number; messages: number; failed: number }> => {
  let messages = 0; let failed = 0;
  const accounts = (await emailAccountRepo.all('TYPE#EMAIL_ACCOUNT', { index: 'GSI2' })).filter((a) => a.status !== 'disconnected' && !a.setupPending);
  for (const account of accounts) {
    const tenantId = (account as typeof account & { tenantId: string }).tenantId;
    await runWithTenant(tenantId, async () => { try {
      const provider = await mailProviderFor(account);
      const { messages: changes, nextCursor } = await provider.listChanges(account.syncCursor, account.syncSince || account.syncFolders ? { since: account.syncSince, folders: account.syncFolders } : undefined);
      messages += await ingestMessages(account, changes);
      await emailAccountRepo.update(account.id, { syncCursor: nextCursor || account.syncCursor, lastSyncAt: nowIso(), status: 'connected', statusMessage: null });
    } catch (err) {
      failed++;
      console.error('mail sync failed', account.id, err);
      await emailAccountRepo.update(account.id, { status: 'error', statusMessage: String((err as Error).message).slice(0, 300) }).catch(() => undefined);
    } });
  }
  await DraftsDue();
  return { accounts: accounts.length, messages, failed };
};
