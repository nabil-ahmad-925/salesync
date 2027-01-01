import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { activityRepo } from '../db/repos';
import { doc, tableForEntityKey } from '../db/client';
import { bump, eventItem, transact } from '../db/tx';
import { listChildIds, syncRelations, type Parent } from '../db/relations';
import type { Activity } from '../types/activity';
import { deleteFromCalendar } from './calendar-sync';

export const parentsOf = (a: Pick<Activity, 'contactId' | 'participantIds' | 'organizationId' | 'leadId' | 'dealId'>): Parent[] => [
  ...(a.contactId ? [{ type: 'CONTACT' as const, id: a.contactId }] : []), ...(a.organizationId ? [{ type: 'ORG' as const, id: a.organizationId }] : []),
  ...(a.leadId ? [{ type: 'LEAD' as const, id: a.leadId }] : []), ...(a.dealId ? [{ type: 'DEAL' as const, id: a.dealId }] : []),
  ...a.participantIds.map((id) => ({ type: 'CONTACT' as const, id })),
].filter((parent, index, parents) => parents.findIndex((candidate) => pkOf(candidate) === pkOf(parent)) === index);
export const pkOf = (p: Parent) => `${p.type}#${p.id}`;
export const nextAt = (a: Activity) => `${a.dueDate}T${a.dueTime ?? '23:59'}:00.000Z`;

export async function recompute(parents: Parent[]): Promise<void> {
  for (const p of parents) {
    const ids = await listChildIds(p, 'ACT#', { limit: 500 });
    const acts = await activityRepo.getMany(ids.items);
    const next = acts.filter((a) => !a.done).sort((a, b) => nextAt(a).localeCompare(nextAt(b)))[0];
    const last = acts.filter((a) => a.doneAt).map((a) => a.doneAt as string).sort().pop() ?? null;
    const names: Record<string, string> = { '#n': 'nextActivityAt', '#l': 'lastActivityAt' };
    const values: Record<string, unknown> = { ':n': next ? nextAt(next) : null, ':l': last };
    let expr = 'SET #n = :n, #l = :l';
    if (p.type === 'LEAD') { names['#i'] = 'nextActivityId'; values[':i'] = next?.id ?? null; expr += ', #i = :i'; }
    await doc.send(new UpdateCommand({ TableName: tableForEntityKey(pkOf(p)), Key: { PK: pkOf(p), SK: 'META' }, UpdateExpression: expr, ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeNames: names, ExpressionAttributeValues: values })).catch(() => undefined);
  }
}

/** Deletes an activity and its calendar event, whether it was deleted in Salesync or in the calendar. */
export async function removeActivity(a: Activity, actorId: string): Promise<void> {
  const parents = parentsOf(a);
  const own: Record<string, number> = a.done ? { totalActivities: -1, doneActivities: -1 } : { totalActivities: -1, undoneActivities: -1 };
  await transact([activityRepo.buildSoftDelete(a), ...(await syncRelations(`ACT#${a.id}`, [])), ...parents.map((p) => bump(pkOf(p), own)),
    eventItem({ entityType: 'activity', entityId: a.id, actorId, type: 'deleted', ownerId: a.ownerId })]);
  await deleteFromCalendar(a).catch((e) => console.error('calendar delete failed', e));
  await recompute(parents);
}
