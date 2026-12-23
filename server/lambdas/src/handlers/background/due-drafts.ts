import { draftRepo } from '../../shared/db/repos';
import { enqueueSend } from '../../shared/services';
import { nowIso } from '../../shared/db/util';

                                                                                                      
export async function DraftsDue(): Promise<number> {
  const due = await draftRepo.query({ index: 'GSI2', pk: 'DRAFT#SCHEDULED', skBetween: ['', `${nowIso()}~`], limit: 50 });
  for (const d of due.items) {
    await draftRepo.update(d.id, { scheduledAt: null });
    await enqueueSend(d.id);
  }
  return due.items.length;
}
