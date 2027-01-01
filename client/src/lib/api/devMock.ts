import { localDay } from '../dates';
import { ApiError } from './client';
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

function mockInsights(q: Record<string, string | number | boolean | null | undefined>) {
  const day = (d: Date) => localDay(d);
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

const companies: Record<string, unknown>[] = [
  { id: 'platform', name: 'Salesync', adminName: 'Husnain Abbas', adminEmail: 'dev@example.com', adminUserId: 'u1', status: 'active', createdAt: '2026-11-02T09:00:00.000Z', createdBy: 'u1', adminStatus: 'active', isPlatform: true },
  { id: 't-acme', name: 'Acme Corp', adminName: 'Ayesha Khan', adminEmail: 'ayesha@acme.example', adminUserId: 'u9', status: 'active', createdAt: '2026-12-20T09:00:00.000Z', createdBy: 'u1', adminStatus: 'invited', isPlatform: false },
];

const meUser = { id: 'u1', tenantId: 'platform', email: 'dev@example.com', name: 'Husnain Abbas', roleId: 'r-admin', isActive: true, avatarUrl: null, timezone: null as string | null, lastLoginAt: ts, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null };
const MOCK_AREAS = ['contacts', 'organizations', 'leads', 'deals', 'activities', 'notes', 'files'];
const MOCK_READ = [...MOCK_AREAS, 'pipelines', 'settings', 'insights', 'projects', 'canvas'].map((a) => `${a}:read`);
const MOCK_MANAGE = [...MOCK_READ, ...[...MOCK_AREAS, 'projects', 'canvas'].flatMap((a) => [`${a}:write`, `${a}:delete`]), 'pipelines:manage', 'settings:manage', 'projects:credentials', 'calendar:own', 'inbox:own'];
const MOCK_PERMISSIONS: Record<string, string[]> = { admin: [...MOCK_MANAGE, 'users:manage', 'roles:manage'], manager: MOCK_MANAGE, rep: [...MOCK_READ, ...MOCK_AREAS.flatMap((a) => [`${a}:write`, `${a}:delete_own`]), 'calendar:own', 'inbox:own'], viewer: MOCK_READ };
const sysRole = (name: string) => ({ id: `r-${name}`, name, permissions: MOCK_PERMISSIONS[name]!, isSystem: true, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null });
const roles: (Omit<ReturnType<typeof sysRole>, 'isSystem'> & { isSystem: boolean })[] = ['admin', 'manager', 'rep', 'viewer'].map(sysRole);
const person = (id: string, name: string, email: string, role: string, inviteStatus: string, extra: Record<string, unknown> = {}) => ({ ...meUser, id, name, email, roleId: `r-${role}`, inviteStatus, lastLoginAt: inviteStatus === 'invited' ? null : ts, ...extra });
const team: Record<string, unknown>[] = [
  { ...meUser, inviteStatus: 'active' },
  person('u2', 'Sara Malik', 'sara@example.com', 'manager', 'active'),
  person('u3', 'Bilal Ahmed', 'bilal@example.com', 'rep', 'active'),
  person('u4', 'Zainab Raza', 'zainab@example.com', 'rep', 'invited'),
  person('u5', 'Omar Farooq', 'omar@example.com', 'viewer', 'disabled', { isActive: false }),
];

const sampleState = { status: 'ready', count: 38, canClear: true };

const dayOff = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const act = (id: string, type: string, subject: string, day: number, time: string | null, extra: Record<string, unknown> = {}) => ({ id, type, subject, done: false, doneAt: null, dueDate: dayOff(day), dueTime: time, durationMinutes: time ? 30 : null, priority: null, ownerId: 'u1', dealId: null, leadId: null, contactId: null, organizationId: null, participantIds: [], attendeeEmails: [], location: null, videoLink: null, note: null, calendarAccountId: null, externalEventId: null, calendarSyncPending: false, calendarSyncError: null, calendarSyncAction: null, pendingOldCalendarAccountId: null, pendingOldExternalEventId: null, calendarEventRemoved: false, pendingLookupExternalEventId: null, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null, ...extra });
const acts: Record<string, unknown>[] = [
  act('a1', 'meeting', '[Sample] Contract decision: review terms', 0, '11:00', { dealId: 'd3', contactId: 'pe1', organizationId: 'o1', priority: 'high', durationMinutes: 60 }),
  act('a2', 'meeting', '[Sample] Introduce Projects to the team', 0, null),
  act('a3', 'call', '[Sample] Security decision: reminder call', 1, '15:30', { dealId: 'd2', contactId: 'pe1', organizationId: 'o1', priority: 'medium' }),
  act('a4', 'call', '[Sample] Pricing follow-up', -4, '10:00', { done: true, doneAt: ts, dealId: 'd2' }),
  act('a5', 'task', '[Sample] Send proposal draft', -1, null, { leadId: 'le1', priority: 'low' }),
  act('a6', 'email', '[Sample] Share case study', 3, '09:00', { contactId: 'pe1', ownerId: 'u2' }),
  act('a7', 'lunch', '[Sample] Lunch with Bluecore', 2, '13:00', { organizationId: 'o2', durationMinutes: 90, location: 'Cafe Aylanto' }),
  act('a8', 'deadline', '[Sample] Tender submission', 6, null, { dealId: 'd3' }),
];
const savedFilters: Record<string, unknown>[] = [];
const schedLinks: Record<string, unknown>[] = [{ id: 'sl1', ownerId: 'u1', slug: 'sales-call', title: 'Sales call', durationOptions: [30, 45], weeklyHours: { mon: [{ start: '09:00', end: '17:00' }], tue: [{ start: '09:00', end: '17:00' }], wed: [{ start: '09:00', end: '13:00' }] }, timezone: 'Asia/Karachi', bufferMinutes: 10, minNoticeHours: 4, maxDaysAhead: 30, isActive: true, createdAt: ts, updatedAt: ts, createdBy: 'u1', deletedAt: null }];
type Q = Record<string, string | number | boolean | null | undefined>;
function listActs(q: Q, own = false) {
  let xs = acts.filter((a) => !a.deletedAt);
  if (q.from) xs = xs.filter((a) => String(a.dueDate) >= String(q.from)); if (q.to) xs = xs.filter((a) => String(a.dueDate) <= String(q.to));
  if (q.done === 'false' || q.done === 'true') xs = xs.filter((a) => a.done === (q.done === 'true'));
  if (q.type) xs = xs.filter((a) => a.type === q.type);
  if (own || q.mine) xs = xs.filter((a) => a.ownerId === 'u1'); else if (q.ownerId) xs = xs.filter((a) => a.ownerId === q.ownerId);
  for (const k of ['dealId', 'leadId', 'contactId', 'organizationId']) if (q[k]) xs = xs.filter((a) => a[k] === q[k]);
  if (q.filter) { try { const f = JSON.parse(String(q.filter)) as { match: string; conditions: { field: string; operator: string; value?: unknown }[] }; const t = (a: Record<string, unknown>, c: { field: string; operator: string; value?: unknown }) => { const v = a[c.field]; const empty = v === null || v === undefined || v === ''; return c.operator === 'is_empty' ? empty : c.operator === 'is_not_empty' ? !empty : c.operator === 'in' ? Array.isArray(c.value) && c.value.includes(v) : c.operator === 'contains' ? String(v ?? '').toLowerCase().includes(String(c.value ?? '').toLowerCase()) : c.operator === 'eq' ? v === c.value : true; }; xs = xs.filter((a) => (f.match === 'any' ? f.conditions.some((c) => t(a, c)) : f.conditions.every((c) => t(a, c)))); } catch { /* ignore */ } }
  return { items: xs.map((a) => ({ ...a })) };
}
function mockActivityWrite(method: string, path: string, body: unknown): unknown {
  const b = (body ?? {}) as Record<string, unknown>;
  if (method === 'POST' && path === '/activities') { const a = act(`a${Date.now()}`, String(b.type), String(b.subject), 0, null, { ...b, createdAt: new Date().toISOString() }); acts.push(a); return a; }
  let m = /^\/activities\/(\w+)\/done$/.exec(path); if (m) { const a = acts.find((x) => x.id === m![1]); if (a) Object.assign(a, { done: b.done !== false, doneAt: b.done !== false ? new Date().toISOString() : null }); return a; }
  m = /^\/activities\/(\w+)$/.exec(path); if (m) { const a = acts.find((x) => x.id === m![1]); if (!a) return {}; if (method === 'DELETE') { a.deletedAt = ts; return { ok: true }; } Object.assign(a, b); return a; }
  if (method === 'POST' && path === '/saved-filters') { const f = { id: `f${Date.now()}`, ownerId: 'u1', isShared: false, match: 'all', ...b }; savedFilters.push(f); return f; }
  m = /^\/saved-filters\/(\w+)$/.exec(path); if (m) { const i = savedFilters.findIndex((x) => x.id === m![1]); if (method === 'DELETE') { savedFilters.splice(i, 1); return { ok: true }; } Object.assign(savedFilters[i]!, b); return savedFilters[i]; }
  if (method === 'POST' && path === '/scheduling-links') { const l = { id: `sl${Date.now()}`, ownerId: 'u1', bufferMinutes: 0, minNoticeHours: 4, maxDaysAhead: 30, isActive: true, ...b }; schedLinks.push(l); return l; }
  m = /^\/scheduling-links\/(\w+)$/.exec(path); if (m) { const i = schedLinks.findIndex((x) => x.id === m![1]); if (method === 'DELETE') { schedLinks.splice(i, 1); return { ok: true }; } Object.assign(schedLinks[i]!, b); return schedLinks[i]; }
  return undefined;
}

const day = (n: number) => { const d = new Date(Date.now() + n * 86_400_000); return localDay(d); };
const phases = [['ph1', 'Kick-off', '#2563eb'], ['ph2', 'Setup', '#7c3aed'], ['ph3', 'Testing', '#e0a100'], ['ph4', 'Go-Live', '#16a34a']].map(([id, name, color], i) => ({ id: id!, name: name!, color: color!, rank: `r${i}` }));
const project = (id: string, title: string, columnId: string, extra: Record<string, unknown> = {}) => ({ id, title, columnId, rank: id, summary: '', clientName: null as string | null, liveUrl: null, repoUrl: null, completedOn: null as string | null,
  techStack: [] as string[], tags: [] as string[], startDate: null as string | null, endDate: null as string | null, linkedDealIds: [] as string[], progressSource: 'tasks', memberIds: ['u1'], looms: [], links: [], credentials: [], checklist: [] as { done: boolean }[],
  attachmentFileIds: [] as string[], isArchived: false, archivedAt: null as string | null, version: 0, createdAt: ts, updatedAt: ts, createdBy: 'u1', ...extra });
const projects = [
  project('pr1', '[Sample] Clinic booking system', 'ph2', { clientName: 'Crescent Health', tags: ['Web'], startDate: day(-12), endDate: day(24), linkedDealIds: ['d2'] }),
  project('pr2', '[Sample] Company website', 'ph1', { clientName: 'Bluecore Systems', startDate: day(-30), endDate: day(-2), memberIds: ['u2'] }),
  project('pr3', '[Sample] Support desk rollout', 'ph3', { clientName: 'Axiom Telecom', tags: ['Support', 'Web'], startDate: day(5), endDate: day(60), memberIds: ['u1', 'u3'] }),
];
const ptask = (id: string, projectId: string, phaseId: string, subject: string, due: number, done = false, priority: string | null = null) => ({ id, projectId, phaseId, groupId: null, subject, done, doneAt: done ? ts : null, startDate: null, dueDate: day(due), assigneeIds: ['u1'], priority, notesCount: 0, description: '', milestone: false, parentId: null as string | null, dependsOn: [] as string[], version: 0, createdAt: ts, updatedAt: ts, createdBy: 'u1' });
const ptasks = [ptask('t1', 'pr1', 'ph2', 'Agree the booking flow', -6, true), ptask('t2', 'pr1', 'ph2', 'Design the booking screens', 3, false, 'high'), ptask('t3', 'pr1', 'ph3', 'Test with clinic staff', 18), ptask('t4', 'pr2', 'ph1', 'Collect page content', -4, false, 'medium'), ptask('t5', 'pr3', 'ph3', 'Write the test plan', 12, false, 'low')];
const pnotes: { id: string; taskId: string; authorId: string; content: string; createdAt: string; updatedAt: string }[] = [];
function shownProject(p: (typeof projects)[number]) {
  const fromList = p.progressSource === 'checklist'; const all = fromList ? p.checklist : ptasks.filter((t) => t.projectId === p.id);
  const done = all.filter((t) => t.done).length;
  const mine = ptasks.filter((t) => t.projectId === p.id);
  return { ...p, taskCount: mine.length, doneTaskCount: mine.filter((t) => t.done).length, progress: { source: p.progressSource, done, total: all.length, percent: all.length ? Math.round((done / all.length) * 100) : 0 } };
}
function listTasks(q: Record<string, unknown>) {
  const status = q.status || 'open'; const who = q.assigneeId === 'me' ? 'u1' : q.assigneeId;
  return ptasks.filter((t) => (status === 'all' || t.done === (status === 'done')) && (!q.projectId || t.projectId === q.projectId) && (!q.phaseId || t.phaseId === q.phaseId) && (!q.priority || t.priority === q.priority)
    && (!who || t.assigneeIds.includes(String(who))) && (!q.dueFrom || t.dueDate >= String(q.dueFrom)) && (!q.dueTo || t.dueDate <= String(q.dueTo))).map((t) => ({ ...t }));
}
const mailboxes: { id: string; ownerId: string; provider: string; address: string; isShared: boolean; status: string; statusMessage: null; lastSyncAt: string | null; setupPending: boolean }[] = [];
let templates = [['Intro after a call', 'Good talking to you', true, 'u1'], ['Proposal follow-up', 'Any questions on the proposal?', false, 'u1'], ['Holiday notice', 'We are away next week', true, 'u2']].map(([name, subject, isShared, ownerId], i) => ({ id: `tp${i}`, name, subject, isShared, ownerId, bodyHtml: '<p>Hi,</p><p><br></p><p>Thanks for your time.</p>', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) as Record<string, unknown>);
const mailAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
function sampleThreads() {
  const links = (contactIds: string[] = [], dealIds: string[] = []) => ({ contactIds, organizationIds: [], leadIds: [], dealIds });
  const t = (id: string, name: string, email: string, subject: string, snippet: string, hours: number, isUnread: boolean, l = links()) => ({ id, accountId: 'mb1', subject, snippet, participants: [{ name, email }], folder: 'inbox', isUnread, messageCount: 1, lastMessageAt: mailAgo(hours), links: l, ownerId: 'u1' });
  if (!mailboxes[0] || mailboxes[0].setupPending) return [];
  return [
    t('th1', '[Sample] Benjamin Leon', 'benjamin@example.com', 'Collaboration next steps', 'Could we go over the proposal this week?', 2, true, links([contact.id], [deals[0]!.id])),
    t('th2', '[Sample] Tony Turner', 'tony@example.com', 'IT infrastructure quote', 'Thanks, the numbers look reasonable.', 26, false),
    t('th3', '[Sample] Product news', 'news@example.com', 'What is new this month', 'Three updates worth a look.', 90, false),
  ];
}
function sampleThread(id: string) {
  const thread = sampleThreads().find((x) => x.id === id); if (!thread) return { items: [] };
  const from = thread.participants[0]!;
  return { thread, messages: [{ id: `${id}-m1`, threadId: id, providerMessageId: id, direction: 'inbound', from, to: [{ email: mailboxes[0]!.address }], cc: [], bcc: [], subject: thread.subject, snippet: thread.snippet, sentAt: thread.lastMessageAt, attachmentFileIds: [], bodyHtml: `<p>Hi,</p><p>${thread.snippet}</p><p>Best,<br>${from.name}</p>` }] };
}
function mockMailWrite(method: string, path: string, body: unknown): unknown {
  const b = (body ?? {}) as Record<string, unknown>;
  const c = /^\/integrations\/(google|microsoft)\/connect-url$/.exec(path);
  if (method === 'POST' && c && (b.kinds as string[] | undefined)?.join() === 'mail') {
    mailboxes.splice(0, mailboxes.length, { id: 'mb1', ownerId: 'u1', provider: c[1]!, address: String(b.loginHint), isShared: false, status: 'connected', statusMessage: null, lastSyncAt: null, setupPending: true });
    return { preview: true };
  }
  if (method === 'POST' && /\/start-sync$/.test(path)) { Object.assign(mailboxes[0]!, { setupPending: false, lastSyncAt: new Date().toISOString() }); return mailboxes[0]; }
  return undefined;
}
function mockProjectWrite(method: string, path: string, body: unknown): unknown {
  const b = (body ?? {}) as Record<string, unknown>;
  const nm = /^\/project-tasks\/(\w+)\/notes(?:\/(\w+))?$/.exec(path); if (nm) {
    const t = ptasks.find((x) => x.id === nm[1])!; const i = pnotes.findIndex((x) => x.id === nm[2]);
    if (method === 'DELETE') { pnotes.splice(i, 1); t.notesCount--; return { ok: true }; }
    if (method === 'PATCH') return Object.assign(pnotes[i]!, b);
    const now = new Date().toISOString(); const n = { id: `n${Date.now()}`, taskId: t.id, authorId: 'u1', content: String(b.content), createdAt: now, updatedAt: now }; pnotes.unshift(n); t.notesCount++; return n;
  }
  if (method === 'POST' && path === '/projects') { const p = project(`pr${Date.now()}`, String(b.title), String(b.columnId), b); projects.push(p); return shownProject(p); }
  if (method === 'POST' && path === '/project-columns') { const c = { id: `ph${Date.now()}`, name: String(b.name), color: String(b.color), rank: `r${phases.length}` }; const at = phases.findIndex((x) => x.id === b.beforeId); phases.splice(at < 0 ? phases.length : at, 0, c); phases.forEach((x, i) => { x.rank = `r${String(i).padStart(3, '0')}`; }); return c; }
  let m = /^\/project-columns\/(\w+)$/.exec(path); if (m) { const i = phases.findIndex((x) => x.id === m![1]); if (method === 'DELETE') { phases.splice(i, 1); return { ok: true }; } Object.assign(phases[i]!, b); return phases[i]; }
  const again = /^\/project-tasks\/(\w+)(\/undone)?$/.exec(path); const was = again && ptasks.find((x) => x.id === again[1]);
  const into = method === 'POST' && path === '/project-tasks' ? b.projectId : was?.done && ((method === 'POST' && again![2]) || (method === 'PATCH' && b.done === false)) ? was.projectId : null;
  const closed = !into ? undefined : projects.find((x) => x.id === into && x.completedOn);
  if (closed) { if (!b.reopenProject) throw new ApiError(409, 'project_completed', `"${closed.title}" is completed. Reopen it to do this.`); closed.completedOn = null; }
  delete b.reopenProject;
  if (method === 'POST' && path === '/project-tasks') { const t = { ...ptask(`t${Date.now()}`, '', '', '', 0), dueDate: null, assigneeIds: [], ...b } as unknown as (typeof ptasks)[number]; ptasks.push(t); return t; }
  m = /^\/project-tasks\/(\w+)(\/(done|undone))?$/.exec(path); if (m) { const i = ptasks.findIndex((x) => x.id === m![1]); if (method === 'DELETE') { ptasks.splice(i, 1); return { ok: true }; } Object.assign(ptasks[i]!, m[3] ? { done: m[3] === 'done' } : b); return ptasks[i]; }
  m = /^\/projects\/(\w+)(\/(move|archive|unarchive))?$/.exec(path); if (m) { const i = projects.findIndex((x) => x.id === m![1]); const p = projects[i]; if (!p) return undefined; if (method === 'DELETE') { projects.splice(i, 1); return { ok: true }; }
    Object.assign(p, m[3] === 'archive' ? { isArchived: true, archivedAt: new Date().toISOString() } : m[3] === 'unarchive' ? { isArchived: false, columnId: b.columnId ?? p.columnId } : m[3] === 'move' ? { columnId: b.columnId } : b); return shownProject(p); }
  return undefined;
}

const cvFolders: Record<string, unknown>[] = [{ id: 'cf1', parentId: null, name: 'Sales playbooks', rank: 'a', createdAt: ts, updatedAt: ts }, { id: 'cf2', parentId: 'cf1', name: 'Onboarding', rank: 'b', createdAt: ts, updatedAt: ts }];
const cvBoards: Record<string, unknown>[] = [{ id: 'cv1', folderId: null, title: 'Account plan', tags: ['planning'], isArchived: false, viewport: { x: 0, y: 0, zoom: 1 }, createdAt: ts, updatedAt: ts }];
const cvNode = (id: string, x: number, y: number, extra: Record<string, unknown>) => ({ id, canvasId: 'cv1', x, y, width: 260, height: 140, zIndex: 0, color: null, version: 0, ...extra });
const cvNodes: Record<string, unknown>[] = [cvNode('n1', 80, 80, { type: 'text', markdown: 'Goals for this account', color: '#3b73d9' }), cvNode('n2', 460, 200, { type: 'link', url: 'https://example.com' })];
const cvEdges: Record<string, unknown>[] = [{ id: 'e1', canvasId: 'cv1', fromNodeId: 'n1', toNodeId: 'n2', label: 'research', fromSide: 'right', toSide: 'left' }];
function mockCanvas(method: string, path: string, body: unknown, q: Record<string, unknown> = {}): unknown {
  const b = (body ?? {}) as Record<string, unknown>; const now = new Date().toISOString();
  if (path === '/canvas-folders') { if (method === 'GET') return { items: cvFolders }; const f = { parentId: null, ...b, id: `cf${Date.now()}`, rank: 'z', createdAt: now, updatedAt: now }; cvFolders.push(f); return f; }
  let m = /^\/canvas-folders\/(\w+)$/.exec(path);
  if (m) { const i = cvFolders.findIndex((f) => f.id === m![1]); if (method === 'DELETE') { cvFolders.splice(i, 1); return { ok: true }; } return Object.assign(cvFolders[i]!, b); }
  if (path === '/canvases') {
    if (method === 'POST') { const c = { folderId: null, tags: [], ...b, id: `cv${Date.now()}`, isArchived: false, viewport: { x: 0, y: 0, zoom: 1 }, createdAt: now, updatedAt: now }; cvBoards.push(c); return c; }
    const text = q.q ? String(q.q).toLowerCase() : ''; const archived = !!q.archived;
    return { items: cvBoards.filter((c) => c.isArchived === archived && (!q.tag || (c.tags as string[]).includes(String(q.tag))) && (text ? String(c.title).toLowerCase().includes(text) : archived || c.folderId === (q.folderId ?? null))) };
  }
  m = /^\/canvases\/(\w+)(\/changes)?$/.exec(path); if (!m) return undefined;
  const c = cvBoards.find((x) => x.id === m![1]); if (!c) return undefined;
  if (m[2]) {
    const put = (list: Record<string, unknown>[], items: Record<string, unknown>[], extra: (x: Record<string, unknown>) => Record<string, unknown>) => items.map((x) => { const i = list.findIndex((y) => y.id === x.id); const next = { ...(list[i] ?? {}), ...x, ...extra(x), canvasId: c.id }; if (i < 0) list.push(next); else list[i] = next; return next; });
    const drop = (list: Record<string, unknown>[], ids: string[]) => ids.forEach((id) => { const i = list.findIndex((y) => y.id === id); if (i >= 0) list.splice(i, 1); });
    const nodes = put(cvNodes, b.upsertNodes as Record<string, unknown>[], (x) => ({ version: x.version === undefined ? 0 : Number(x.version) + 1 }));
    put(cvEdges, b.upsertEdges as Record<string, unknown>[], () => ({})); drop(cvNodes, b.deleteNodeIds as string[]); drop(cvEdges, b.deleteEdgeIds as string[]);
    return { nodes };
  }
  if (method === 'GET') return { canvas: c, nodes: cvNodes.filter((n) => n.canvasId === c.id), edges: cvEdges.filter((e) => e.canvasId === c.id) };
  if (method === 'DELETE') { cvBoards.splice(cvBoards.indexOf(c), 1); return { ok: true }; }
  return Object.assign(c, b, { updatedAt: now });
}

const addedLeads: (typeof lead)[] = [];
const archivedThreads = new Set<string>();

// Matching rules for "Merge duplicates", with the server's defaults (server/lambdas/src/shared/domain/duplicates.ts).
type DupKind = 'contact' | 'organization';
interface DupRules { skipEmptyFields: boolean; rules: { id: string; conditions: { field: string }[] }[] }
const dupFields: Record<DupKind, [string, string][]> = {
  contact: [['name', 'Name'], ['organizationId', 'Organization'], ['email', 'Email'], ['phone', 'Phone'], ['linkedinUrl', 'LinkedIn URL'], ['role', 'Role'], ['statusId', 'Status'], ['sourceChannelId', 'Source channel'], ['ownerId', 'Owner'], ['labelIds', 'Labels']],
  organization: [['name', 'Name'], ['website', 'Website'], ['linkedinUrl', 'LinkedIn URL'], ['address', 'Address'], ['industryId', 'Industry'], ['ownerId', 'Owner'], ['labelIds', 'Labels']],
};
const dupRules: Record<DupKind, DupRules> = {
  contact: { skipEmptyFields: true, rules: [['name', 'organizationId'], ['name', 'email'], ['name', 'phone']].map((c) => ({ id: c.join('-'), conditions: c.map((field) => ({ field })) })) },
  organization: { skipEmptyFields: true, rules: [] },
};
let dupMerged = false; let importPolls = 0;
const dupPreview = (kind: DupKind, set: DupRules) => ({
  total: kind === 'contact' && set.rules.length && !dupMerged ? 1 : 0, items: kind === 'contact' && set.rules.length && !dupMerged ? [{ items: [contact, { ...contact, id: 'pe2' }], matchedRuleIds: [set.rules[0]!.id] }] : [],
  configured: set.rules.length > 0, scanned: kind === 'contact' && dupMerged ? 1 : 2, truncated: false,
});
function duplicates(method: string, path: string, body?: unknown, query?: Record<string, unknown>) {
  const [route, qs] = path.split('?'); const kind: DupKind = (query?.entityType ?? new URLSearchParams(qs).get('entityType')) === 'organization' ? 'organization' : 'contact';
  if (route === '/contacts/merge') { dupMerged = true; return contact; }
  if (route === '/contacts/duplicates/preview') return dupPreview('contact', dupRules.contact);
  if (route === '/organizations/duplicates/preview') return dupPreview('organization', dupRules.organization);
  if (route === '/duplicate-rules/preview') return dupPreview(kind, body as DupRules);
  if (route === '/duplicate-rules/fields') return { entityType: kind, items: dupFields[kind].map(([key, label]) => ({ key, label })) };
  if (route === '/duplicate-rules') { if (method === 'PUT') dupRules[kind] = body as DupRules; return { id: kind, entityType: kind, ...dupRules[kind] }; }
  return undefined;
}

export function devMock(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | null | undefined>): unknown {
  // Preview mode has nowhere to import to, so this only plays out the steps: every import reports the same sample result.
  if (path === '/imports') { importPolls = 0; return { id: 'imp1', uploadUrl: '/contacts/' }; }
  if (path.startsWith('/imports/')) { const over = importPolls++ > 0; return { id: 'imp1', kind: 'contact', status: over ? 'done' : 'running', total: over ? 3 : 0, created: over ? 2 : 0, skipped: over ? 1 : 0, errors: over ? [{ row: 4, message: 'No name or email' }] : [] }; }
  const dup = duplicates(method, path, body, query); if (dup !== undefined) return dup;
  if (method !== 'GET') {
    if (/^\/canvas/.test(path)) return mockCanvas(method, path, body, query);
    const w = mockActivityWrite(method, path, body) ?? mockProjectWrite(method, path, body) ?? mockMailWrite(method, path, body); if (w !== undefined) return w;
    const mv = /^\/deals\/(\w+)\/(move|won|lost|reopen)$/.exec(path); const d = mv && deals.find((x) => x.id === mv[1]);
    if (d && mv) {
      if (mv[2] === 'move') { d.stageId = String((body as { stageId?: string })?.stageId ?? d.stageId); d.stageChangedAt = new Date().toISOString(); }
      else { const now = new Date().toISOString(); d.status = mv[2] === 'reopen' ? 'open' : mv[2]!; Object.assign(d, { wonAt: mv[2] === 'won' ? now : null, lostAt: mv[2] === 'lost' ? now : null, lostReason: mv[2] === 'lost' ? (body as { reason?: string })?.reason ?? null : null }); }
      return d;
    }
    if (method === 'POST' && path === '/tenants') {
      const b = body as { companyName: string; adminName: string; adminEmail: string };
      if (companies.some((c) => c.adminEmail === b.adminEmail)) throw new Error('That email already has a Salesync account. Each person can belong to one company only.');
      const c = { id: `t-${Date.now()}`, name: b.companyName, adminName: b.adminName, adminEmail: b.adminEmail, adminUserId: 'u-new', status: 'active', createdAt: new Date().toISOString(), createdBy: 'u1', adminStatus: 'invited', isPlatform: false };
      companies.unshift(c); return c;
    }
    if (/^\/tenants\/[^/]+\/resend-invite$/.test(path)) return { ok: true };
    const rm = /^(?:\/tenants\/[^/]+)?\/roles(?:\/([^/]+))?$/.exec(path);
    if (rm) {
      const at = roles.findIndex((r) => r.id === rm[1]);
      if (method === 'POST') { const r = { ...sysRole('viewer'), ...(body as object), id: `r-${Date.now()}`, isSystem: false }; roles.push(r); return r; }
      if (method === 'DELETE') { roles.splice(at, 1); return { ok: true }; }
      return Object.assign(roles[at]!, body);
    }
    if (method === 'PATCH' && path === '/me') { Object.assign(meUser, body); Object.assign(team[0]!, body); return meUser; }
    if (method === 'POST' && path === '/users') {
      const b = body as { name: string; email: string; roleId: string };
      if (team.some((u) => u.email === b.email)) throw new Error('That email already has a Salesync account. Each person can belong to one company only.');
      const u = { ...meUser, id: `u-${Date.now()}`, name: b.name, email: b.email, roleId: b.roleId, lastLoginAt: null, inviteStatus: 'invited' };
      team.push(u); return u;
    }
    const um = /^\/users\/([^/]+)(\/role|\/resend-invite)?$/.exec(path); const tu = um && team.find((u) => u.id === um[1]);
    if (tu && um) {
      if (um[2] === '/resend-invite') return { ok: true };
      const b = body as { roleId?: string; isActive?: boolean };
      Object.assign(tu, b, b.isActive === false ? { inviteStatus: 'disabled' } : b.isActive === true ? { inviteStatus: tu.lastLoginAt ? 'active' : 'invited' } : {});
      return tu;
    }
    if (method === 'DELETE' && path === '/sample-data') { sampleState.status = 'cleared'; sampleState.canClear = false; return { ...sampleState }; }
    if (method === 'POST' && (path === '/contacts' || path === '/organizations')) return { id: `new${Date.now()}`, ...(body as object) };
    if (method === 'POST' && path === '/leads') { const l = { ...lead, contact: null, organization: null, nextActivityAt: null, ...(body as object), id: `le${Date.now()}`, createdAt: new Date().toISOString() } as typeof lead; addedLeads.unshift(l); return l; }
    const lm = /^\/leads\/(\w+)(\/(archive|unarchive))?$/.exec(path); const l = lm && [...addedLeads, lead].find((x) => x.id === lm[1]);
    if (l && lm) { Object.assign(l, lm[3] ? { isArchived: lm[3] === 'archive', archivedAt: lm[3] === 'archive' ? new Date().toISOString() : null } : body); return l; }
    const dm = /^\/deals\/(\w+)$/.exec(path); const dd = dm && deals.find((x) => x.id === dm[1]);
    if (dd && method === 'PATCH') { Object.assign(dd, body); return dd; }
    const tp = /^\/email-templates(?:\/(\w+))?$/.exec(path);
    if (tp) {
      const now = new Date().toISOString();
      if (method === 'DELETE') { templates = templates.filter((t) => t.id !== tp[1]); return { ok: true }; }
      if (method === 'PATCH') return Object.assign(templates.find((t) => t.id === tp[1])!, body, { updatedAt: now });
      const t = { ...(body as object), id: `tp${Date.now()}`, ownerId: 'u1', createdAt: now, updatedAt: now }; templates.push(t); return t;
    }
    const ta = /^\/inbox\/threads\/(\w+)\/archive$/.exec(path);
    if (ta) { if ((body as { archive?: boolean }).archive === false) archivedThreads.delete(ta[1]!); else archivedThreads.add(ta[1]!); return { ok: true }; }
    return {};
  }
  // Hands out pages and cursors as the server does. Set localStorage "preview.rows" to fill the lists with that many copies.
  const copies = Number(localStorage.getItem('preview.rows') ?? 0); const limit = Number(query?.limit ?? 0);
  const page = (items: unknown[]) => { const at = Number(query?.cursor ?? 0); return limit ? { items: items.slice(at, at + limit), nextCursor: at + limit < items.length ? String(at + limit) : undefined } : { items }; };
  const counted = (items: unknown[]) => (limit ? { ...page(items), total: items.length } : page(items));
  const grown = <T extends { id: string }>(few: T[], rename: (x: T, n: number) => object = () => ({})) => (copies && few.length ? Array.from({ length: copies }, (_, i) => (i < few.length ? few[i]! : { ...few[i % few.length]!, id: `${few[i % few.length]!.id}x${i}`, ...rename(few[i % few.length]!, i) })) : few);
  // A record's own history, long enough to need its later pages.
  if (copies && (query?.contactId || query?.organizationId || query?.dealId) && ['/activities', '/notes', '/files'].includes(path)) {
    const old = (i: number) => new Date(Date.now() - i * 3_600_000 * (path === '/notes' ? 5 : 2)).toISOString();
    if (path === '/activities') return page(Array.from({ length: copies * 2 }, (_, i) => act(`ha${i}`, 'call', `Call ${i + 1}`, -i, null, { createdAt: old(i), contactId: 'pe1', done: i !== copies * 2 - 1, doneAt: i !== copies * 2 - 1 ? old(i) : null })).filter((x) => query.done === undefined || String(x.done) === String(query.done)));
    if (path === '/notes') return page(Array.from({ length: copies }, (_, i) => ({ id: `hn${i}`, contentHtml: `<p>Note ${i + 1}</p>`, contentText: `Note ${i + 1}`, pinned: i === copies - 1, links: {}, authorId: 'u1', createdVia: 'ui', createdAt: old(i), updatedAt: old(i) })).filter((n) => !query.pinned || n.pinned));
  }
  if (copies && /\/comments$/.test(path)) return page(Array.from({ length: copies }, (_, i) => ({ id: `cm${i}`, authorId: 'u1', content: `Comment ${copies - i}`, createdAt: new Date(Date.now() - i * 60_000).toISOString() })));
  if (copies && limit && !query?.contactId && !query?.organizationId && ['/contacts', '/organizations', '/leads', '/deals', '/activities', '/project-tasks', '/canvases', '/inbox/threads', '/projects/archived', '/email-templates'].includes(path) && !query?.copied) {
    const { limit: _l, cursor: _c, ...rest } = query!; void _l; void _c; const few = (devMock(method, path, body, { ...rest, copied: true }) as { items: { id: string; name?: string; title?: string; subject?: string }[] }).items;
    if (few.length) return page(Array.from({ length: copies }, (_, i) => { const x = few[i % few.length]!; const k = x.title !== undefined ? 'title' : x.name !== undefined ? 'name' : 'subject'; return i < few.length ? x : { ...x, id: `${x.id}x${i}`, [k]: `${x[k]} ${i + 1}` }; }));
  }
  if (/^\/tenants\/[^/]+\/roles$/.test(path)) return counted([...roles]);
  if (/^\/canvas/.test(path)) return mockCanvas(method, path, body, query);
  switch (path) {
    case '/me': return { user: { ...meUser }, role: { id: 'r-admin', name: 'admin' }, permissions: [] };
    case '/users': {
      const people = grown(team as { id: string; name: string; email: string; isActive: boolean; inviteStatus: string }[], (x, n) => ({ name: `${x.name} ${n + 1}` })).map((u) => ({ ...u })); if (!query?.status) return page(people);
      const st = (u: (typeof people)[number]) => (!u.isActive ? 'deactivated' : u.inviteStatus); const t = String(query.q ?? '').toLowerCase();
      const counts = people.reduce<Record<string, number>>((n, u) => ({ ...n, [st(u)]: (n[st(u)] ?? 0) + 1 }), { all: people.length });
      return { ...counted(people.filter((u) => (query.status === 'all' || st(u) === query.status) && `${u.name} ${u.email}`.toLowerCase().includes(t)).sort((a, b) => a.name.localeCompare(b.name))), counts };
    }
    case '/roles': return counted(grown([...roles], (x, n) => ({ name: `${x.name} ${n + 1}`, isSystem: false })));
    case '/inbox/drafts': return counted(mailboxes[0] ? grown([{ id: 'dr1', accountId: 'mb1', to: ['sara@example.com'], cc: [], bcc: [], subject: '[Sample] Draft', bodyHtml: '', status: query?.box ? 'failed' : 'draft', error: query?.box ? 'Refused' : null, scheduledAt: null, templateId: null, updatedAt: ts }], (x, n) => ({ subject: `${x.subject} ${n + 1}` })) : []);
    case '/pipelines': return page([pipeline, pipeline2]);
    case '/channels': return page([{ id: 'c1', key: 'linkedin', name: 'LinkedIn', color: '#0a66c2', order: 0, isActive: true }, { id: 'c2', key: 'upwork', name: 'Upwork', color: '#14a800', order: 1, isActive: true }]);
    case '/labels': return counted(grown([{ id: 'l1', name: 'HOT', color: '#d8452f', entityTypes: ['contact', 'organization', 'lead', 'deal'] }, { id: 'l2', name: 'WARM', color: '#e0a100', entityTypes: ['lead', 'deal'] }], (x, n) => ({ name: `${x.name} ${n + 1}` })));
    case '/field-options': return page([{ id: 'st1', fieldKey: 'contact.status', label: 'connection request sent', color: '#64748b', order: 0, isActive: true }]);
    case '/users-directory': return page([{ ...owner, email: 'husnain@irislabs.net', avatarUrl: null }, { id: 'u2', name: 'Sara Malik', email: 'sara@example.com', avatarUrl: null }, { id: 'u3', name: 'Bilal Ahmed', email: 'bilal@example.com', avatarUrl: null }]);
    case '/calendar/events': return listActs(query ?? {}, true);
    case '/history': { if (query?.entityType !== 'deal') return page([]); const ev = (id: string, type: string, changes: unknown[]) => ({ id, entityType: 'deal', entityId: query.entityId, actorId: meUser.id, at: ts, type, channelId: null, ownerId: null, pipelineId: 'p1', changes, meta: {} });
      return page([ev('h1', 'stage_changed', [{ field: 'stageId', from: stages[0]!.id, to: stages[1]!.id }]), ev('h2', 'updated', [{ field: 'followerIds', from: [], to: ['u2'] }, { field: 'title', from: 'Old title', to: 'New title' }, { field: 'ownerId', from: 'u2', to: 'u3' }, { field: 'value', from: { amount: 50, currency: 'PKR' }, to: { amount: 67, currency: 'PKR' } }]), ev('h3', 'deal_created', [])]); }
    case '/saved-filters': return page(savedFilters);
    case '/scheduling-links': return counted(grown(schedLinks as { id: string; title: string }[], (x, n) => ({ title: `${x.title} ${n + 1}` })));
    case '/search': { const t = String(query?.q ?? '').toLowerCase(); const hit = (s: string) => s.toLowerCase().includes(t);
      return { deals: deals.filter((d) => hit(d.title)), leads: hit(lead.title) ? [lead] : [], contacts: hit(contact.name) ? [contact] : [], organizations: [org('o1', '[Sample] Axiom Telecom'), org('o2', '[Sample] Bluecore Systems')].filter((o) => hit(o.name)) }; }
    case '/deals/board': return { closed: query?.showClosed ? Object.fromEntries(['won', 'lost'].map((s) => [s, { deals: deals.filter((d) => d.status === s) }])) : undefined, pipeline: { id: 'p1', name: pipeline.name, stages }, columns: stages.map((s) => { const ds = deals.filter((d) => d.stageId === s.id && d.status === 'open'); return { stage: s, deals: ds, totals: { count: ds.length, byCurrency: ds.length ? { PKR: ds.reduce((n, d) => n + d.value.amount, 0) } : {} } }; }) };
    case '/deals': return page(deals.filter((d) => !query?.status || d.status === query.status));
    case '/leads': return page([...addedLeads, lead].filter((l) => l.isArchived === !!query?.archived));
    case '/contacts': return page([contact]);
    case '/organizations': return page([org('o1', '[Sample] Axiom Telecom'), org('o2', '[Sample] Bluecore Systems')]);
    case '/contacts/duplicates': return page([[contact, { ...contact, id: 'pe2' }]]);
    case '/email-templates': { const q = String(query?.q ?? '').toLowerCase(); const fit = templates.filter((t) => (!query?.show || query.show === 'all' || (query.show === 'mine' ? t.ownerId === 'u1' : t.isShared)) && `${t.name} ${t.subject}`.toLowerCase().includes(q)); return page(limit ? fit.reverse() : fit.sort((a, b) => String(a.name).localeCompare(String(b.name)))); }
    case '/inbox/threads': { const folder = query?.folder ?? 'inbox'; return page(folder === 'inbox' || folder === 'archive' ? sampleThreads().filter((t) => archivedThreads.has(t.id) === (folder === 'archive')).map((t) => ({ ...t, folder })) : []); }
    case '/integrations/accounts': return { emailAccounts: mailboxes.map((m) => ({ ...m })), calendarAccounts: [] };
    case '/project-board': return { columns: phases.map((c) => ({ ...c, cards: [] })) };
    case '/projects': {
      const live = grown(projects.filter((x) => !x.isArchived).map(shownProject), (x, n) => ({ title: `${x.title} ${n + 1}` })); if (!query?.sort) return page(live);
      const val = (p: (typeof live)[number]) => { const k = String(query.sort); return String(({ phase: phases.find((c) => c.id === p.columnId)?.name, progress: String(p.progress.percent).padStart(3, '0'), client: p.clientName, start: p.startDate, end: p.endDate, labels: p.tags.join(), owner: p.memberIds.join(), created: p.createdAt, updated: p.updatedAt, completed: p.completedOn } as Record<string, unknown>)[k] ?? p.title); };
      const f = query.filter ? JSON.parse(String(query.filter)) as { conditions: { value: string }[] } : null;
      return counted(live.filter((p) => (!query.memberId || p.memberIds.includes(String(query.memberId))) && (!query.state || (query.state === 'completed') === !!p.completedOn) && (!f || f.conditions.every((c) => p.title.toLowerCase().includes(String(c.value).toLowerCase())))).sort((a, b) => (query.dir === 'asc' ? 1 : -1) * val(a).localeCompare(val(b))));
    }
    case '/projects/archived': return page(projects.filter((x) => x.isArchived).map(shownProject));
    case '/project-tasks': return page(listTasks(query ?? {}));
    case '/sample-data': return { ...sampleState };
    case '/platform/access': return { isPlatformAdmin: typeof window !== 'undefined' && window.location.pathname.startsWith('/companies') };
    case '/tenants': return counted(grown(companies as { id: string; name: string; isPlatform: boolean }[], (x, n) => ({ name: `${x.name} ${n + 1}`, isPlatform: false })));
    case '/insights/overview': return mockInsights(query ?? {});
    default: break;
  }
  let m = /^\/deals\/(\w+)$/.exec(path); if (m) return { ...(deals.find((d) => d.id === m![1]) ?? deals[0]!), contact, organization: org('o1', '[Sample] Axiom Telecom'), participants: [], originLead: { id: 'le1', title: 'kjhg' }, pipeline };
  m = /^\/leads\/(\w+)$/.exec(path); if (m) return { ...([...addedLeads, lead].find((x) => x.id === m![1]) ?? lead), contact, organization: org('o1', '[Sample] Axiom Telecom') };
  m = /^\/contacts\/(\w+)$/.exec(path); if (m) return { ...contact, organization: org('o1', '[Sample] Axiom Telecom') };
  m = /^\/organizations\/(\w+)$/.exec(path); if (m) return { ...org('o1', '[Sample] Axiom Telecom'), contacts: [contact] };
  m = /^\/projects\/(\w+)$/.exec(path); if (m) return shownProject(projects.find((x) => x.id === m![1]) ?? projects[0]!);
  m = /^\/project-tasks\/(\w+)\/notes$/.exec(path); if (m) return page(pnotes.filter((n) => n.taskId === m![1]));
  if (/^\/integrations\/accounts\/\w+\/folders$/.test(path)) return page([{ id: 'INBOX', name: 'Inbox' }, { id: 'SENT', name: 'Sent' }, { id: 'Label_1', name: 'Clients' }]);
  m = /^\/inbox\/threads\/(\w+)$/.exec(path); if (m) return sampleThread(m[1]!);
  if (path.startsWith('/view-preferences/')) return { columns: [], sortBy: null, sortDirection: null, dealCardFields: [], lastPipelineId: null, activeFilterId: null };
  if (path === '/activities') return listActs(query ?? {});
  m = /^\/activities\/(\w+)$/.exec(path); if (m) return acts.find((a) => a.id === m![1]);
  m = /^\/scheduling-links\/(\w+)\/slots$/.exec(path); if (m) return { calendarAccountId: 'c', timezone: 'Asia/Karachi', duration: 30, slots: ['09:00', '09:40', '10:20', '11:00', '14:00', '14:40'] };
  return page([]);
}
