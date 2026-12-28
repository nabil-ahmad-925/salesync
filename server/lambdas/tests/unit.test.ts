import { describe, expect, it } from 'vitest';
import { rankBetween } from '../src/shared/db/rank';
import { parseCsv, mapHeaders } from '../src/shared/csv';
import { metricsFor, statKeys } from '../src/shared/domain/stats';
import { matchCondition, buildFilter } from '../src/shared/http/list';
import { cleanPoints } from '../src/shared/domain/contacts';
import { parseAddressList } from '../src/shared/integrations/mime';
import { localRange, toLocalParts } from '../src/shared/domain/calendar-sync';
import { SYSTEM_ROLES, PERMISSIONS } from '../src/shared/types/permissions';
import { CreateContactInput } from '../src/shared/types/contact';

describe('rankBetween', () => {
  it('always sorts strictly between its neighbours, even after many inserts at the same spot', () => {
    let hi: string | null = null;
    const ranks: string[] = [];
    for (let i = 0; i < 60; i++) { const r = rankBetween(null, hi); if (hi) expect(r < hi).toBe(true); ranks.push(r); hi = r; }                                         
    expect([...ranks].sort().reverse()).toEqual(ranks);
    let a = rankBetween(null, null); let b = rankBetween(a, null);
    for (let i = 0; i < 60; i++) { const m = rankBetween(a, b); expect(m > a && m < b).toBe(true); a = m; }
  });
  it('rejects inverted bounds', () => { expect(() => rankBetween('b', 'a')).toThrow(); });
});

describe('csv', () => {
  it('handles quotes, commas, escaped quotes and newlines in fields', () => {
    expect(parseCsv('a,b\r\n"x, y","he said ""hi"""\n"line1\nline2",z\n')).toEqual([['a', 'b'], ['x, y', 'he said "hi"'], ['line1\nline2', 'z']]);
  });
  it('maps common header spellings', () => {
    expect(mapHeaders(['First Name', 'Surname', 'Work Email', 'Company', 'LinkedIn Profile'])).toEqual({ firstName: 0, lastName: 1, email: 2, organization: 3, linkedin: 4 });
  });
});

describe('stats mapping', () => {
  it('maps events to metrics, adds won value, and ignores mirrored events', () => {
    expect(metricsFor({ type: 'deal_won', meta: { value: 500 } })).toEqual([{ metric: 'deals_won', valueSum: 0 }, { metric: 'won_value', valueSum: 500 }]);
    expect(metricsFor({ type: 'outreach_sent', meta: {} })).toEqual([{ metric: 'reached', valueSum: 0 }]);
    expect(metricsFor({ type: 'note_added', meta: {} })).toEqual([]);
    expect(metricsFor({ type: 'outreach_sent', meta: { mirror: true } })).toEqual([]);
  });
  it('updates four counters when channel and owner are known, and only the totals otherwise; reached has no pipeline dimension', () => {
    expect(statKeys('reached', 'c1', 'o1').sort()).toEqual(['reached#ALL#ALL#ALL', 'reached#ALL#o1#ALL', 'reached#c1#ALL#ALL', 'reached#c1#o1#ALL']);
    expect(statKeys('reached', null, null)).toEqual(['reached#ALL#ALL#ALL']);
    // reached is not pipeline-scoped, so a pipelineId is ignored and every combo still falls back to ALL.
    expect(statKeys('reached', 'c1', 'o1', 'p1').sort()).toEqual(['reached#ALL#ALL#ALL', 'reached#ALL#o1#ALL', 'reached#c1#ALL#ALL', 'reached#c1#o1#ALL']);
  });
  it('splits the eight counters by pipeline too for a pipeline-scoped metric like deals_created', () => {
    expect(statKeys('deals_created', 'c1', 'o1', 'p1').sort()).toEqual([
      'deals_created#ALL#ALL#ALL', 'deals_created#ALL#ALL#p1', 'deals_created#ALL#o1#ALL', 'deals_created#ALL#o1#p1',
      'deals_created#c1#ALL#ALL', 'deals_created#c1#ALL#p1', 'deals_created#c1#o1#ALL', 'deals_created#c1#o1#p1',
    ]);
    expect(statKeys('deals_created', null, null, null)).toEqual(['deals_created#ALL#ALL#ALL']);
  });
});

describe('filters', () => {
  const row = { totalActivities: 3, name: 'Acme Corp', labelIds: ['a', 'b'], note: null };
  it('supports the operators from the Org list screenshot', () => {
    expect(matchCondition(row, { field: 'totalActivities', operator: 'gt', value: 0 })).toBe(true);
    expect(matchCondition(row, { field: 'name', operator: 'contains', value: 'acme' })).toBe(true);
    expect(matchCondition(row, { field: 'labelIds', operator: 'eq', value: 'b' })).toBe(true);
    expect(matchCondition(row, { field: 'note', operator: 'is_empty' })).toBe(true);
    expect(matchCondition(row, { field: 'totalActivities', operator: 'in', value: [1, 2] })).toBe(false);
  });
  it('combines with all or any', () => {
    const c = [{ field: 'totalActivities', operator: 'gt' as const, value: 5 }, { field: 'name', operator: 'contains' as const, value: 'corp' }];
    expect(buildFilter('all', c)!(row)).toBe(false);
    expect(buildFilter('any', c)!(row)).toBe(true);
  });
});

describe('small helpers', () => {
  it('keeps exactly one primary email and lowercases', () => {
    const r = cleanPoints([{ value: 'A@x.com', label: 'work', primary: false }, { value: 'a@X.com', label: 'work', primary: false }, { value: 'b@x.com', label: 'home', primary: true }], true);
    expect(r.map((p) => p.value)).toEqual(['a@x.com', 'b@x.com']);
    expect(r.filter((p) => p.primary)).toHaveLength(1);
  });
  it('parses address lists', () => { expect(parseAddressList('"Doe, Jane" <JANE@x.com>, bob@y.com')).toEqual([{ name: 'Doe, Jane', email: 'jane@x.com' }, { email: 'bob@y.com' }]); });
  it('computes calendar ranges and local time', () => {
    expect(localRange({ dueDate: '2026-12-31', dueTime: '23:30', durationMinutes: 60 })).toEqual({ startIso: '2026-12-31T23:30:00', endIso: '2027-01-01T00:30:00' });
    expect(toLocalParts('2026-12-18T20:00:00Z', 'Asia/Karachi')).toEqual({ date: '2026-12-19', time: '01:00' });
  });
});

describe('permission matrix', () => {
  it('only contains known permissions and gives admin everything the others have', () => {
    for (const perms of Object.values(SYSTEM_ROLES)) for (const p of perms) expect(PERMISSIONS).toContain(p);
    for (const p of SYSTEM_ROLES.manager) expect(SYSTEM_ROLES.admin).toContain(p);
    expect(SYSTEM_ROLES.manager).not.toContain('users:manage');
    expect(SYSTEM_ROLES.rep).toContain('contacts:delete_own');
    expect(SYSTEM_ROLES.viewer).not.toContain('contacts:write');
    expect(SYSTEM_ROLES.viewer).not.toContain('inbox:own');
  });
  it('never accepts server-owned fields from the client', () => {
    const parsed = CreateContactInput.parse({ firstName: 'A', openDealsCount: 99, name: 'hacked', repliedAt: '2026-01-01T00:00:00Z' });
    expect(parsed).toEqual({ firstName: 'A', role: '' });
  });
});
