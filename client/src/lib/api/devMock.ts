                                                                                                             
const ts = '2026-12-17T10:40:00.000Z';
const stageNames: [string, number, number | null][] = [['Qualified', 20, 7], ['Demo Scheduled', 40, null], ['Demo Completed', 60, null], ['Proposal Made', 70, null], ['Negotiations', 85, null], ['Contract Signed', 95, null]];
const stages = stageNames.map(([name, probability, rottenAfterDays], i) => ({ id: `s${i}`, pipelineId: 'p1', name, order: i, probability, rottenAfterDays }));
const pipeline = { id: 'p1', name: 'Sales pipeline', order: 0, isVisible: true, defaultChannelId: 'c1', dealProbabilityEnabled: true, stages, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null };
const pipeline2 = { ...pipeline, id: 'p2', name: 'Onboarding pipeline', order: 1, stages: stages.slice(0, 3).map((s) => ({ ...s, pipelineId: 'p2', id: `t${s.order}` })) };
const owner = { id: 'u1', name: 'Husnain Abbas' };
const base = { followerIds: ['u1'], labelIds: ['l1'], contactId: 'pe1', participantIds: [], organizationId: 'o1', expectedCloseDate: '2026-12-30', probability: null, originLeadId: null, sourceOrigin: 'manual', sourceChannelId: 'c1', sourceChannelRef: null, products: [], sequenceIds: [], bccToken: 'x', totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null, emailMessagesCount: 0, version: 1, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null, wonAt: null, lostAt: null, lostReason: null, ownerId: 'u1' };
const deal = (id: string, title: string, org: string, amount: number, stage: number, extra: Record<string, unknown> = {}) => ({ ...base, id, title, value: { amount, currency: 'PKR' }, pipelineId: 'p1', stageId: `s${stage}`, stageChangedAt: ts, status: 'open', nextActivityAt: null, organization: { id: 'o1', name: org }, owner, rotten: false, activityWarning: true, ...extra });
const deals: ReturnType<typeof deal>[] = [deal('d1', 'wfewfef', 'wfewfef', 67, 0), deal('d2', '[Sample] Cloud Migration Project', '[Sample] Axiom Telecom', 98000, 0), deal('d3', '[Sample] Managed IT Support Contract', '[Sample] Bluecore Systems', 31200, 5, { rotten: true, activityWarning: false })];
const contact = { id: 'pe1', firstName: '[Sample] Mark', lastName: 'Evans', name: '[Sample] Mark Evans', ownerId: 'u1', followerIds: ['u1'], labelIds: [], emails: [{ value: 'mark.evans@axiomtelecom.com', label: 'work', primary: true }], phones: [{ value: '737-555-0763', label: 'work', primary: true }], organizationId: 'o1', statusId: 'st1', sourceChannelId: 'c1', linkedinUrl: null, firstReachedAt: ts, repliedAt: null, openDealsCount: 1, closedDealsCount: 0, totalActivities: 4, doneActivities: 3, undoneActivities: 1, lastActivityAt: ts, nextActivityAt: null, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null };
const org = (id: string, name: string) => ({ id, name, ownerId: 'u1', followerIds: [], labelIds: [], address: null, website: null, linkedinUrl: null, industryId: null, annualRevenue: null, numberOfEmployees: null, contactsCount: 1, openDealsCount: 1, closedDealsCount: 0, totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null, nextActivityAt: null, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null });
const lead = { id: 'le1', title: 'kjhg', ownerId: 'u1', labelIds: ['l1'], value: { amount: 455, currency: 'PKR' }, expectedCloseDate: '2026-12-09', contactId: 'pe1', organizationId: 'o1', sourceOrigin: 'manual', sourceChannelId: 'c1', sourceChannelRef: null, nextActivityId: null, nextActivityAt: null, totalActivities: 0, doneActivities: 0, undoneActivities: 0, lastActivityAt: null, isArchived: false, archivedAt: null, convertedDealId: null, convertedAt: null, sequenceIds: [], bccToken: 'x', createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null };

/** Preview-only: unlike a fixed answer, this follows the from/to dates and the channel filter, so the page reacts like the real API does. */
function mockInsights(q: Record<string, string | number | boolean | null | undefined>) {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const to = String(q.to || day(new Date())); const from = String(q.from || day(new Date(Date.parse(to) - 29 * 86_400_000)));
  const chans = [{ id: 'c1', name: 'LinkedIn', color: '#0a66c2', k: 1 }, { id: 'c2', name: 'Upwork', color: '#14a800', k: 0.45 }].filter((c) => !q.channelId || c.id === q.channelId);
  const hash = (s: string) => [...s].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 9973, 7);
  const days: string[] = []; for (let t = Date.parse(from); t <= Date.parse(to) && days.length < 400; t += 86_400_000) days.push(day(new Date(t)));
  const per = (c: (typeof chans)[number], d: string) => { const reached = Math.round((2 + (hash(c.id + d) % 6)) * c.k); return { reached, replies: Math.round(reached * (0.15 + (hash(d + c.id) % 20) / 100)) }; };
  const daily = days.map((date) => ({ date, reached: chans.reduce((n, c) => n + per(c, date).reached, 0), replies: chans.reduce((n, c) => n + per(c, date).replies, 0) }));
  const perChannel = chans.map((c) => { const r = days.reduce((n, d) => n + per(c, d).reached, 0); const p = days.reduce((n, d) => n + per(c, d).replies, 0);
    return { channel: { id: c.id, name: c.name, color: c.color }, reached: r, replies: p, responseRate: r ? Math.round((p / r) * 1000) / 10 : 0, leads: Math.round(p * 0.5), meetings: Math.round(p * 0.35), dealsWon: Math.round(p * 0.1) }; });
  const sum = (k: 'reached' | 'replies' | 'leads' | 'meetings' | 'dealsWon') => perChannel.reduce((n, c) => n + c[k], 0);
  const reached = sum('reached'); const replies = sum('replies');
  return { range: { from, to }, totals: { reached, replies, responseRate: reached ? Math.round((replies / reached) * 1000) / 10 : 0, leadsCreated: sum('leads'), dealsCreated: sum('dealsWon') + 2, dealsWon: sum('dealsWon'), dealsLost: 1, wonValue: sum('dealsWon') * 18000, meetingsBooked: sum('meetings'), meetingsLast7Days: Math.round(sum('meetings') / 4), meetingsLast30Days: sum('meetings') },
    funnel: [{ stage: 'Reached', count: reached }, { stage: 'Replies', count: replies }, { stage: 'Leads', count: sum('leads') }, { stage: 'Meetings', count: sum('meetings') }, { stage: 'Deals won', count: sum('dealsWon') }], daily, perChannel };
}

export function devMock(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | null | undefined>): unknown {
  if (method !== 'GET') {
                                                                                                     
    const mv = /^\/deals\/(\w+)\/(move|won|lost|reopen)$/.exec(path); const d = mv && deals.find((x) => x.id === mv[1]);
    if (d && mv) {
      if (mv[2] === 'move') { d.stageId = String((body as { stageId?: string })?.stageId ?? d.stageId); d.stageChangedAt = new Date().toISOString(); }
      else d.status = mv[2] === 'reopen' ? 'open' : mv[2]!;
      return d;
    }
    return {};
  }
  const page = (items: unknown[]) => ({ items });
  switch (path) {
    case '/me': return { user: { id: 'u1', email: 'dev@example.com', name: 'Husnain Abbas', roleId: 'admin', isActive: true, avatarUrl: null, timezone: 'UTC' }, role: { id: 'admin', name: 'admin' }, permissions: [] };
    case '/pipelines': return page([pipeline, pipeline2]);
    case '/channels': return page([{ id: 'c1', key: 'linkedin', name: 'LinkedIn', color: '#0a66c2', order: 0, isActive: true }, { id: 'c2', key: 'upwork', name: 'Upwork', color: '#14a800', order: 1, isActive: true }]);
    case '/labels': return page([{ id: 'l1', name: 'HOT', color: '#d8452f', entityTypes: ['contact', 'organization', 'lead', 'deal'] }, { id: 'l2', name: 'WARM', color: '#e0a100', entityTypes: ['lead', 'deal'] }]);
    case '/field-options': return page([{ id: 'st1', fieldKey: 'contact.status', label: 'connection request sent', color: '#64748b', order: 0, isActive: true }]);
    case '/users-directory': return page([{ ...owner, email: 'husnain@irislabs.net', avatarUrl: null }]);
    case '/deals/board': return { pipeline: { id: 'p1', name: pipeline.name, stages }, columns: stages.map((s) => { const ds = deals.filter((d) => d.stageId === s.id && d.status === 'open'); return { stage: s, deals: ds, totals: { count: ds.length, byCurrency: ds.length ? { PKR: ds.reduce((n, d) => n + d.value.amount, 0) } : {} } }; }) };
    case '/deals': return page(deals);
    case '/leads': return page([lead]);
    case '/contacts': return page([contact]);
    case '/organizations': return page([org('o1', '[Sample] Axiom Telecom'), org('o2', '[Sample] Bluecore Systems')]);
    case '/contacts/duplicates': return page([[contact, { ...contact, id: 'pe2' }]]);
    case '/integrations/accounts': return { emailAccounts: [], calendarAccounts: [] };
    case '/project-board': return { columns: [] };
    case '/insights/overview': return mockInsights(query ?? {});
    default: break;
  }
  let m = /^\/deals\/(\w+)$/.exec(path); if (m) return { ...(deals.find((d) => d.id === m![1]) ?? deals[0]!), contact, organization: org('o1', '[Sample] Axiom Telecom'), participants: [], originLead: { id: 'le1', title: 'kjhg' }, pipeline };
  m = /^\/leads\/(\w+)$/.exec(path); if (m) return { ...lead, contact, organization: org('o1', '[Sample] Axiom Telecom') };
  m = /^\/contacts\/(\w+)$/.exec(path); if (m) return { ...contact, organization: org('o1', '[Sample] Axiom Telecom') };
  m = /^\/organizations\/(\w+)$/.exec(path); if (m) return { ...org('o1', '[Sample] Axiom Telecom'), contacts: [contact] };
  if (path.startsWith('/view-preferences/')) return { columns: [], sortBy: null, sortDirection: null, dealCardFields: [], lastPipelineId: null, activeFilterId: null };
  if (path === '/activities') return page([{ id: 'a1', type: 'call', subject: '[Sample] Contract decision: follow up', done: false, doneAt: null, dueDate: '2026-12-10', dueTime: null, durationMinutes: null, priority: null, ownerId: 'u1', dealId: 'd3', leadId: null, contactId: 'pe1', organizationId: null, participantIds: [], attendeeEmails: [], location: null, videoLink: null, note: null, calendarAccountId: null, externalEventId: null, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null }, { id: 'a2', type: 'meeting', subject: '[Sample] Introduce Projects to the team', done: false, doneAt: null, dueDate: '2026-12-19', dueTime: '10:00', durationMinutes: 30, priority: null, ownerId: 'u1', dealId: null, leadId: null, contactId: null, organizationId: null, participantIds: [], attendeeEmails: [], location: null, videoLink: null, note: null, calendarAccountId: null, externalEventId: null, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null }]);
  return page([]);
}
