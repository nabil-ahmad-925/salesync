import { activityRepo, calendarAccountRepo, userRepo } from '../../shared/db/repos';
import { nowIso } from '../../shared/db/util';
import { calendarProviderFor } from '../../shared/integrations';
import { activityIdForExternal, toLocalParts } from '../../shared/domain/calendar-sync';
import { runWithTenant } from '../../shared/db/tenant-context';

                                                                                                                             
export const handler = async (): Promise<{ accounts: number; updated: number; failed: number }> => {
  let updated = 0; let failed = 0;
  const accounts = (await calendarAccountRepo.all('TYPE#CALENDAR_ACCOUNT', { index: 'GSI2' })).filter((a) => a.status !== 'disconnected');
  for (const account of accounts) {
    const tenantId = (account as typeof account & { tenantId: string }).tenantId;
    await runWithTenant(tenantId, async () => { try {
      const calendarId = account.calendarId ?? 'primary';
      const provider = await calendarProviderFor(account);
      const changes = await provider.listChanges(calendarId, account.syncToken);
      for (const ev of changes.events) {
        const id = await activityIdForExternal(account.id, ev.externalId);
        const activity = id ? await activityRepo.get(id) : null;
        if (!activity) continue;
        const tz = (await userRepo.get(activity.ownerId))?.timezone ?? 'UTC';
        const start = toLocalParts(ev.startIso, tz);
        const minutes = Math.max(1, Math.round((Date.parse(ev.endIso) - Date.parse(ev.startIso)) / 60_000));
        const patch = { subject: ev.subject, dueDate: start.date, dueTime: start.time, durationMinutes: minutes, location: ev.location ?? activity.location, videoLink: ev.videoLink ?? activity.videoLink };
        if (Object.entries(patch).some(([k, v]) => (activity as unknown as Record<string, unknown>)[k] !== v)) { await activityRepo.update(activity.id, patch); updated++; }
      }
      for (const externalId of changes.deletedIds) {
        const id = await activityIdForExternal(account.id, externalId);
        if (id) await activityRepo.update(id, { externalEventId: null }).catch(() => undefined);                                                   
      }
      await calendarAccountRepo.update(account.id, { syncToken: changes.nextSyncToken ?? account.syncToken, lastSyncAt: nowIso(), status: 'connected', statusMessage: null });
    } catch (err) {
      failed++;
      console.error('calendar sync failed', account.id, err);
      await calendarAccountRepo.update(account.id, { status: 'error', statusMessage: String((err as Error).message).slice(0, 300) }).catch(() => undefined);
    } });
  }
  return { accounts: accounts.length, updated, failed };
};
