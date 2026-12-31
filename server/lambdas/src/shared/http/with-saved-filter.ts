import { savedFilterRepo } from '../db/repos';
import { z } from 'zod';
import { FilterCondition } from '../types/config';
import { buildFilter, paramConditions, type Condition } from './list';
import type { Req } from './router';
import { badRequest, notFound } from './errors';

const AdHoc = z.object({ match: z.enum(['all', 'any']).default('all'), conditions: z.array(FilterCondition).max(20) });

                                                                                                                                           
export async function resolveFilter<T>(req: Req, allowed: Record<string, string>): Promise<((item: T) => boolean) | undefined> {
  const conditions: Condition[] = paramConditions(req.query, allowed);
  let match: 'all' | 'any' = 'all';
  if (req.query.filter) {
    let parsed: z.infer<typeof AdHoc>;
    try { parsed = AdHoc.parse(JSON.parse(req.query.filter)); } catch { throw badRequest('filter must be JSON like {"match":"all","conditions":[...]}'); }
    const adhoc = buildFilter<T>(parsed.match, parsed.conditions);
    const rest = await resolveFilter<T>({ ...req, query: { ...req.query, filter: '' } }, allowed);
    return (item) => (adhoc ? adhoc(item) : true) && (rest ? rest(item) : true);
  }
  const id = req.query.savedFilterId;
  if (id) {
    const f = id.length > 64 ? null : await savedFilterRepo.get(id);
    if (!f || (!f.isShared && f.ownerId !== req.ctx.userId)) throw notFound('saved filter');
    if (f.match === 'any' && conditions.length === 0) match = 'any';
    conditions.push(...f.conditions);
    if (f.match === 'any' && conditions.length > f.conditions.length) {
                                                                         
      const qp = buildFilter<T>('all', conditions.slice(0, conditions.length - f.conditions.length));
      const sf = buildFilter<T>('any', f.conditions);
      return (item) => (qp ? qp(item) : true) && (sf ? sf(item) : true);
    }
  }
  return buildFilter<T>(match, conditions);
}
