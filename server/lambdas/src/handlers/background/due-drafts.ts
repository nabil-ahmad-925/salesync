import { draftRepo } from '../../shared/db/repos';
import { enqueueSend } from '../../shared/services';
import { nowIso } from '../../shared/db/util';
import { runWithTenant } from '../../shared/db/tenant-context';

                                                                                                      
export async function DraftsDue(): Promise<number> {
  const due = await draftRepo.query({ index: 'GSI2', pk: 'DRAFT#SCHEDULED', skBetween: ['', `${nowIso()}~`], limit: 50 });
  for (const d of due.items) {
    await runWithTenant((d as typeof d & { tenantId: string }).tenantId, async () => {
      await draftRepo.update(d.id, { scheduledAt: null });
      await enqueueSend(d.id);
    });
  }
  return due.items.length;
}
