import { activityRepo, calendarAccountRepo, userRepo } from '../../shared/db/repos';
import { nowIso } from '../../shared/db/util';
import { calendarProviderFor } from '../../shared/integrations';
import { removeActivity } from '../../shared/domain/activities';
import { activityIdForExternal, pushToCalendar, repairPendingLookup, queueCalendarUpdate, resendForTimezone, retryCalendarRemovals, retryCalendarUpdates, runAccountSwitch, toLocalParts } from '../../shared/domain/calendar-sync';
import { runWithTenant } from '../../shared/db/tenant-context';
import type { Activity } from '../../shared/types/activity';
import { SYSTEM_ACTOR } from '../../shared/domain/tenants';

                                                                                                                             
export const handler = async (): Promise<{ accounts: number; updated: number; failed: number }> => {
  let updated = 0; let failed = 0;
  const accounts = (await calendarAccountRepo.all('TYPE#CALENDAR_ACCOUNT', { index: 'GSI2' })).filter((a) => a.status !== 'disconnected');
  for (const account of accounts) {
    const tenantId = (account as typeof account & { tenantId: string }).tenantId;
    await runWithTenant(tenantId, async () => { try {
      const calendarId = account.calendarId ?? 'primary';
      const provider = await calendarProviderFor(account);
      const ownerTimezone = (await userRepo.get(account.ownerId))?.timezone ?? 'UTC';
      await resendForTimezone(account, ownerTimezone);
      await retryCalendarUpdates(account.id);
      const changes = await provider.listChanges(calendarId, account.syncToken);
      // One record that cannot be saved must not stop the rest. The same changes are then read again next time.
      let skipped = 0;
      const each = async <T,>(items: T[], apply: (item: T) => Promise<void>) => {
        for (const item of items) await apply(item).catch((e) => { skipped++; console.error('calendar change not applied; it is read again next time', account.id, item, e); });
      };
      await each(changes.events, async (ev) => {
        const id = await activityIdForExternal(account.id, ev.externalId);
        const activity = id ? await activityRepo.get(id) : null;
        // An edit made here that has not reached the calendar yet wins over the calendar's older version.
        if (!activity || activity.calendarSyncAction === 'update_event') return;
        const tz = (await userRepo.get(activity.ownerId))?.timezone ?? 'UTC';
        const start = toLocalParts(ev.startIso, tz);
        // The event was sent in another time zone and not moved since: send it again rather than shift the time here.
        const sentIn = activity.calendarTimezone ?? 'UTC';
        if (sentIn !== tz) {
          const sent = toLocalParts(ev.startIso, sentIn);
          if (sent.date === activity.dueDate && sent.time === (activity.dueTime ?? '09:00') && (sent.date !== start.date || sent.time !== start.time)) { await queueCalendarUpdate(activity, null); return; }
        }
        const minutes = Math.max(1, Math.round((Date.parse(ev.endIso) - Date.parse(ev.startIso)) / 60_000));
        // An activity with no time sits at 09:00 in the calendar. Only a move there gives it a time here.
        const placeholder = activity.dueTime === null && start.time === '09:00' && minutes === (activity.durationMinutes ?? 30);
        const patch = { subject: ev.subject, dueDate: start.date, ...(placeholder ? {} : { dueTime: start.time, durationMinutes: minutes }), location: ev.location ?? activity.location, videoLink: ev.videoLink ?? activity.videoLink };
        if (Object.entries(patch).some(([k, v]) => (activity as unknown as Record<string, unknown>)[k] !== v)) { await activityRepo.update(activity.id, patch); updated++; }
      });
      await each(changes.deletedIds, async (externalId) => {
        const id = await activityIdForExternal(account.id, externalId);
        const activity = id ? await activityRepo.get(id) : null;
        // The link must still be current: moving an activity to another calendar also removes the old event.
        if (!activity || activity.externalEventId !== externalId || activity.calendarAccountId !== account.id) return;
        await removeActivity(activity, SYSTEM_ACTOR);
        updated++;
      });
      await retryCalendarRemovals(account.id);
      await calendarAccountRepo.update(account.id, { syncToken: skipped ? account.syncToken : changes.nextSyncToken ?? account.syncToken, ownerTimezone, lastSyncAt: nowIso(), status: 'connected', statusMessage: null });
      const { items: pending } = await activityRepo.query({ index: 'GSI1', pk: `OWNER#${account.ownerId}#ACT`, limit: 50, filter: (a: Activity) => !!a.calendarSyncPending && a.calendarSyncAction !== 'update_event' && (a.calendarAccountId === account.id || a.pendingOldCalendarAccountId === account.id) });
      for (const activity of pending) {
        try {
          if (activity.calendarSyncAction === 'delete_old' || activity.calendarSyncAction === 'create_new') {
            await runAccountSwitch(activity, activity.pendingOldCalendarAccountId, activity.pendingOldExternalEventId);
            updated++;
            continue;
          }
          if (activity.calendarSyncAction === 'repair_lookup') {
            await repairPendingLookup(activity);
            updated++;
            continue;
          }
          const pushed = await pushToCalendar(activity);
          if (pushed) { await activityRepo.update(activity.id, { externalEventId: pushed.externalEventId, videoLink: activity.videoLink ?? pushed.videoLink, calendarSyncPending: false, calendarSyncError: null, calendarEventRemoved: false }); updated++; }
        } catch (e) {
          console.error('calendar push retry failed', activity.id, e);
          await activityRepo.update(activity.id, { calendarSyncError: String((e as Error).message).slice(0, 300) }).catch(() => undefined);
        }
      }
    } catch (err) {
      failed++;
      console.error('calendar sync failed', account.id, err);
      await calendarAccountRepo.update(account.id, { status: 'error', statusMessage: String((err as Error).message).slice(0, 300) }).catch(() => undefined);
    } });
  }
  return { accounts: accounts.length, updated, failed };
};
