                                                                                                             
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

export function devMock(method: string, path: string, body?: unknown): unknown {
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
    case '/insights/overview': return { range: { from: '', to: '' }, totals: { reached: 120, replies: 31, responseRate: 26, leadsCreated: 14, dealsCreated: 6, dealsWon: 2, dealsLost: 1, wonValue: 54000, meetingsBooked: 9, meetingsLast7Days: 3, meetingsLast30Days: 9 }, funnel: [{ stage: 'Reached', count: 120 }, { stage: 'Replies', count: 31 }, { stage: 'Leads', count: 14 }, { stage: 'Meetings', count: 9 }, { stage: 'Deals won', count: 2 }], daily: Array.from({ length: 14 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, reached: 4 + ((i * 7) % 9), replies: (i * 3) % 5 })), perChannel: [{ channel: { id: 'c1', name: 'LinkedIn', color: '#0a66c2' }, reached: 90, replies: 24, responseRate: 27, leads: 10, meetings: 7, dealsWon: 1 }, { channel: { id: 'c2', name: 'Upwork', color: '#14a800' }, reached: 30, replies: 7, responseRate: 23, leads: 4, meetings: 2, dealsWon: 1 }] };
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
