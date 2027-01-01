import { z } from 'zod';
import { dealRepo, userRepo } from '../db/repos';
import { badRequest } from '../http/errors';
import { FilterCondition } from '../types/config';
import type { PortfolioProject } from '../types/project-board';
import { computeProgress } from './projects';

const SORTS = ['title', 'labels', 'progress', 'board', 'phase', 'start', 'end', 'deals', 'client', 'owner', 'id', 'description', 'updated', 'created', 'completed'] as const;
const Filter = z.object({ match: z.enum(['all', 'any']), conditions: z.array(FilterCondition).max(50) });
type Filter = z.infer<typeof Filter>;
type Row = Record<(typeof SORTS)[number], string | string[] | null>;

// The Projects page runs the same rules on the board (client/src/components/projects/kit.tsx, `matches`). Keep the two in step.
function matches(f: Filter, row: Row): boolean {
  const test = (c: Filter['conditions'][number]) => {
    const v = (row as Record<string, string | string[] | null | undefined>)[c.field];
    const list = Array.isArray(v) ? v : v ? [v] : [];
    const want = String(c.value ?? '').trim().toLowerCase();
    switch (c.operator) {
      case 'is_empty': return list.length === 0;
      case 'is_not_empty': return list.length > 0;
      case 'eq': return list.some((x) => x.toLowerCase() === want);
      case 'neq': return !list.some((x) => x.toLowerCase() === want);
      case 'contains': return list.some((x) => x.toLowerCase().includes(want));
      case 'in': return list.some((x) => want.split(',').map((s) => s.trim()).includes(x.toLowerCase()));
      default: {
        if (!list.length) return false;
        const n = list[0]!.slice(0, want.length).localeCompare(want);
        return c.operator === 'gt' ? n > 0 : c.operator === 'gte' ? n >= 0 : c.operator === 'lt' ? n < 0 : n <= 0;
      }
    }
  };
  return f.conditions.length === 0 || (f.match === 'all' ? f.conditions.every(test) : f.conditions.some(test));
}

function readFilter(raw: string | undefined): Filter | null {
  if (!raw) return null;
  let json: unknown;
  try { json = JSON.parse(raw); } catch { throw badRequest('filter must be JSON'); }
  const parsed = Filter.safeParse(json);
  if (!parsed.success) throw badRequest('filter must have match and conditions');
  return parsed.data;
}
function dayIn(timeZone: string | undefined): (at: string) => string {
  try {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
    return (at) => f.format(new Date(at));
  } catch { throw badRequest('tz must be a time zone like Asia/Karachi'); }
}

/** Filters and orders projects by what the list shows, including names that live in other tables. */
export async function arrangeProjects(projects: PortfolioProject[], q: Record<string, string>, phaseName: (columnId: string) => string, boardName: string): Promise<PortfolioProject[]> {
  const sort = (q.sort ?? 'created') as (typeof SORTS)[number];
  if (!SORTS.includes(sort)) throw badRequest(`sort must be one of ${SORTS.join(', ')}`);
  if (q.dir && q.dir !== 'asc' && q.dir !== 'desc') throw badRequest('dir must be asc or desc');
  if (q.state && q.state !== 'open' && q.state !== 'completed') throw badRequest('state must be open or completed');
  const filter = readFilter(q.filter); const day = dayIn(q.tz);
  const needs = (key: string) => sort === key || !!filter?.conditions.some((c) => c.field === key);
  const kept = projects.filter((p) => (!q.memberId || p.memberIds.includes(q.memberId)) && (!q.state || (q.state === 'completed') === !!p.completedOn));

  const [deals, people] = await Promise.all([
    needs('deals') ? dealRepo.getMany(kept.flatMap((p) => p.linkedDealIds)) : [], needs('owner') ? userRepo.getMany(kept.flatMap((p) => p.memberIds)) : [],
  ]);
  const dealTitle = new Map(deals.map((d) => [d.id, d.title])); const personName = new Map(people.map((u) => [u.id, u.name]));
  const rowOf = (p: PortfolioProject): Row => ({
    title: p.title, labels: p.tags, progress: String(computeProgress(p).percent).padStart(3, '0'), board: boardName, phase: phaseName(p.columnId), start: p.startDate, end: p.endDate,
    deals: p.linkedDealIds.map((d) => dealTitle.get(d) ?? ''), client: p.clientName, owner: p.memberIds.map((m) => personName.get(m) ?? ''), id: p.id, description: p.summary,
    updated: p.updatedAt, created: p.createdAt, completed: p.completedOn,
  });
  const text = (v: string | string[] | null) => (Array.isArray(v) ? v.join() : v ?? '');
  const way = q.dir === 'asc' ? 1 : -1;
  return kept.map((p) => ({ p, row: rowOf(p) }))
    .filter(({ row }) => !filter || matches(filter, { ...row, created: day(String(row.created)) }))
    .sort((a, b) => way * text(a.row[sort]).localeCompare(text(b.row[sort])) || a.p.id.localeCompare(b.p.id))
    .map(({ p }) => p);
}
