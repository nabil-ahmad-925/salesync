import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createRouter, withAuth, NoBody, type ApiEvent, type Req } from '../../shared/http/router';
import { HttpError, conflict, forbidden } from '../../shared/http/errors';
import { boardColumnRepo, fieldOptionRepo, channelRepo, roleRepo, userRepo } from '../../shared/db/repos';
import { today } from '../../shared/db/util';
import { listPipelines } from '../../shared/domain/deals';
import { getTenant, isPlatformAdmin } from '../../shared/domain/tenants';
import {
  STALE_MS, addSampleRecord, getSampleState, moveSampleState, revertSampleStats, type SampleKind, type SampleRecord, type SampleState,
} from '../../shared/domain/sample-data';
import type { AuthContext } from '../../shared/types/auth';
import type { User } from '../../shared/types/user';
import { handler as contacts } from '../contacts/index';
import { handler as leads } from '../leads/index';
import { handler as deals } from '../deals/index';
import { handler as activities } from '../activities/index';
import { handler as notes } from '../notes/index';
import { handler as projects } from '../projects/index';
import { handler as insights } from '../insights/index';

/*
 * Sample data for a new company (see shared/domain/sample-data.ts for the life cycle).
 *   GET    /sample-data  anyone in the company: where it stands. The first call in a new company makes the samples.
 *   DELETE /sample-data  a company admin: removes every sample record, then the button that offers it goes away for everyone.
 * Records are made and removed by calling the modules' own API code in this process, as a person would, so nothing here
 * duplicates their rules (counters, links, history, Insights).
 */
type Handler = (e: ApiEvent) => Promise<APIGatewayProxyStructuredResultV2>;
const router = createRouter();

async function api<T = { id: string }>(h: Handler, as: AuthContext, method: string, path: string, body?: unknown): Promise<T> {
  const event = {
    version: '2.0', routeKey: '$default', rawPath: `/api/v1${path}`, rawQueryString: '', headers: { 'x-salesync-via': 'sample-data' },
    requestContext: { http: { method, path: `/api/v1${path}` }, authorizer: { lambda: as } },
    body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false,
  } as unknown as ApiEvent;
  const res = await h(event);
  const status = res.statusCode ?? 500;
  const parsed = res.body ? JSON.parse(res.body) : undefined;
  if (status >= 400) throw Object.assign(new Error(`${method} ${path} -> ${status}: ${parsed?.message ?? ''}`), { status });
  return parsed as T;
}

const day = (offset: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number, hour = 10) => `${day(offset)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const usd = (amount: number) => ({ amount, currency: 'USD' });

/** The example records. Every name starts with [Sample] so nobody mistakes one for a real customer. */
export async function seedSampleData(as: AuthContext): Promise<void> {
  const make = async (kind: SampleKind, h: Handler, path: string, body: unknown): Promise<string> => {
    const { id } = await api(h, as, 'POST', path, body);
    await addSampleRecord({ kind, id });
    return id;
  };

  const channels = await channelRepo.all('CONFIG#CHANNEL');
  const ch = (key: string) => channels.find((c) => c.key === key)?.id ?? null;
  const options = await fieldOptionRepo.all('CONFIG#FIELDOPT');
  const opt = (fieldKey: string, label: string) => options.find((o) => o.fieldKey === fieldKey && o.label === label)?.id ?? null;
  const pipelines = await listPipelines();
  const linkedin = pipelines.find((p) => p.name === 'LinkedIn') ?? pipelines[0];
  const upwork = pipelines.find((p) => p.name === 'Upwork') ?? linkedin;
  if (!linkedin || !upwork) return;   // a company without pipelines gets contacts only below; never expected after provisioning
  const stage = (p: typeof linkedin, i: number) => p.stages[Math.min(i, p.stages.length - 1)]!.id;
  const LI = ch('linkedin'); const UP = ch('upwork');

  const org = (name: string, industry: string, website: string, employees: number) => make('organization', contacts, '/organizations', {
    name: `[Sample] ${name}`, industryId: opt('organization.industry', industry), website, numberOfEmployees: employees,
  });
  const axiom = await org('Axiom Telecom', 'Software', 'https://axiom.example.com', 240);
  const bluecore = await org('Bluecore Systems', 'Software', 'https://bluecore.example.com', 85);
  const northwind = await org('Northwind Retail', 'E-commerce', 'https://northwind.example.com', 410);
  const crescent = await org('Crescent Health', 'Healthcare', 'https://crescent.example.com', 60);

  const person = (first: string, last: string, role: string, organizationId: string, channel: string | null, status: string, email: string) => make('contact', contacts, '/contacts', {
    firstName: `[Sample] ${first}`, lastName: last, role, organizationId, sourceChannelId: channel, statusId: opt('contact.status', status),
    emails: [{ value: email, label: 'work', primary: true }],
  });
  const mark = await person('Mark', 'Evans', 'CTO', axiom, LI, 'Meeting booked', 'mark.evans@axiom.example.com');
  const priya = await person('Priya', 'Nair', 'Head of IT', bluecore, UP, 'Replied', 'priya.nair@bluecore.example.com');
  const daniel = await person('Daniel', 'Brooks', 'Operations Manager', northwind, LI, 'Connected', 'daniel.brooks@northwind.example.com');
  const hina = await person('Hina', 'Qureshi', 'Founder', crescent, LI, 'Replied', 'hina@crescent.example.com');
  const james = await person('James', 'Carter', 'Procurement Lead', axiom, UP, 'Connection request sent', 'james.carter@axiom.example.com');
  const lucia = await person('Lucia', 'Gomez', 'Product Lead', northwind, LI, 'Not interested', 'lucia.gomez@northwind.example.com');

  // Outreach over the last month, so Insights has a graph to show. Each contact counts once as reached and once as replied.
  const outreach: [string, number, number | null][] = [[lucia, -28, null], [hina, -25, -22], [mark, -20, -18], [priya, -12, -10], [daniel, -6, null], [james, -3, null]];
  for (const [contactId, sent, reply] of outreach) {
    await api(insights, as, 'POST', '/outreach-events', { contactId, kind: 'sent', at: at(sent) });
    if (reply !== null) await api(insights, as, 'POST', '/outreach-events', { contactId, kind: 'reply', at: at(reply, 15) });
  }

  await make('lead', leads, '/leads', { title: '[Sample] Website redesign enquiry', contactId: daniel, organizationId: northwind, value: usd(4500), sourceChannelId: LI, expectedCloseDate: day(30) });
  await make('lead', leads, '/leads', { title: '[Sample] Mobile app MVP', contactId: james, organizationId: axiom, value: usd(12000), sourceChannelId: UP, expectedCloseDate: day(45) });
  await make('lead', leads, '/leads', { title: '[Sample] Patient portal', contactId: hina, organizationId: crescent, value: usd(8000), sourceChannelId: LI, expectedCloseDate: day(60) });

  const deal = (title: string, p: typeof linkedin, s: number, amount: number, contactId: string, organizationId: string, channel: string | null, close: number) => make('deal', deals, '/deals', {
    title: `[Sample] ${title}`, pipelineId: p.id, stageId: stage(p, s), value: usd(amount), contactId, organizationId, sourceChannelId: channel, expectedCloseDate: day(close),
  });
  const cloud = await deal('Cloud migration project', linkedin, 3, 24000, mark, axiom, LI, 21);
  const support = await deal('Managed IT support contract', upwork, 2, 9600, priya, bluecore, UP, 14);
  const store = await deal('Online store rebuild', linkedin, 0, 6500, daniel, northwind, LI, 40);
  const clinic = await deal('Clinic booking system', linkedin, 4, 15000, hina, crescent, LI, -2);
  const dashboard = await deal('Sales dashboard', linkedin, 2, 7200, lucia, northwind, LI, -5);
  await api(deals, as, 'POST', `/deals/${clinic}/won`, {});
  await api(deals, as, 'POST', `/deals/${dashboard}/lost`, { reason: 'Went with a cheaper option' });

  const act = (body: Record<string, unknown>) => make('activity', activities, '/activities', { ...body, calendarAccountId: null }); // sample data never reaches a real calendar
  await act({ type: 'call', subject: 'Follow-up call about the proposal', dueDate: day(1), dueTime: '10:00', durationMinutes: 30, dealId: cloud, contactId: mark, organizationId: axiom, priority: 'high' });
  await act({ type: 'meeting', subject: 'Demo of the managed support plan', dueDate: day(3), dueTime: '14:00', durationMinutes: 45, dealId: support, contactId: priya, organizationId: bluecore, videoLink: 'https://meet.example.com/sample-demo' });
  await act({ type: 'task', subject: 'Send the revised quote', dueDate: day(-1), dealId: store, contactId: daniel, organizationId: northwind, priority: 'medium' });
  const kickoff = await act({ type: 'meeting', subject: 'Kick-off meeting', dueDate: day(-5), dueTime: '11:00', durationMinutes: 60, dealId: clinic, contactId: hina, organizationId: crescent });
  const intro = await act({ type: 'email', subject: 'Intro email to James', dueDate: day(-2), contactId: james, organizationId: axiom });
  for (const id of [kickoff, intro]) await api(activities, as, 'POST', `/activities/${id}/done`, {});

  const links = (l: Partial<Record<'contactIds' | 'organizationIds' | 'leadIds' | 'dealIds', string[]>>) => ({ contactIds: [], organizationIds: [], leadIds: [], dealIds: [], ...l });
  await make('note', notes, '/notes', { pinned: true, contentHtml: '<p><strong>Budget confirmed.</strong> Mark wants the migration finished before the end of next quarter. Send the proposal with a phased plan.</p>', links: links({ dealIds: [cloud], contactIds: [mark] }) });
  await make('note', notes, '/notes', { contentHtml: '<p>Priya prefers email over calls. Their current support contract ends next month.</p>', links: links({ contactIds: [priya], organizationIds: [bluecore] }) });
  await make('note', notes, '/notes', { contentHtml: '<p>Northwind runs two online stores. Daniel looks after operations, Lucia after product.</p>', links: links({ organizationIds: [northwind] }) });

  // The project board needs columns. A new company has none, so it gets three ordinary ones that stay after the samples go.
  let columns = (await boardColumnRepo.all('CONFIG#BOARDCOL')).sort((a, b) => a.rank.localeCompare(b.rank));
  if (columns.length === 0) {
    for (const [name, color] of [['Planned', '#64748b'], ['In progress', '#2563eb'], ['Delivered', '#16a34a']] as const) await api(projects, as, 'POST', '/project-columns', { name, color });
    columns = (await boardColumnRepo.all('CONFIG#BOARDCOL')).sort((a, b) => a.rank.localeCompare(b.rank));
  }
  const col = (i: number) => columns[Math.min(i, columns.length - 1)]!.id;
  const project = await make('project', projects, '/projects', {
    title: '[Sample] Clinic booking system', columnId: col(1), summary: 'Online booking and reminders for Crescent Health.', clientName: '[Sample] Crescent Health',
    startDate: day(-5), endDate: day(30), linkedDealIds: [clinic], memberIds: [as.userId], techStack: ['Next.js', 'AWS'],
  });
  await make('project', projects, '/projects', {
    title: '[Sample] Company website', columnId: col(2), summary: 'Marketing site for Bluecore Systems.', clientName: '[Sample] Bluecore Systems',
    completedOn: day(-40), techStack: ['Next.js'],
  });
  const task = (subject: string, due: number, done: boolean) => make('project_task', projects, '/project-tasks', { projectId: project, subject, dueDate: day(due), assigneeIds: [as.userId], done });
  await task('Agree the booking flow with the client', -3, true);
  await task('Design the booking screens', 2, true);
  await task('Build appointment reminders', 9, false);
  await task('Test with clinic staff', 20, false);
}

/** Who the samples are made as: the company's first admin, else any active admin, else the person who opened Salesync. */
async function seeder(req: Req): Promise<AuthContext> {
  const as = (u: User): AuthContext => ({ userId: u.id, tenantId: req.ctx.tenantId, roleId: u.roleId, email: u.email });
  const tenant = await getTenant(req.ctx.tenantId);
  const first = tenant?.adminUserId ? await userRepo.get(tenant.adminUserId) : null;
  if (first?.isActive) return as(first);
  const adminRole = (await roleRepo.all('CONFIG#ROLE')).find((r) => r.isSystem && r.name === 'admin');
  const anyAdmin = adminRole ? (await userRepo.all('TYPE#USER', { index: 'GSI2' })).find((u) => u.isActive && u.roleId === adminRole.id) : undefined;
  return anyAdmin ? as(anyAdmin) : req.ctx;
}

const present = async (req: Req, s: SampleState | null) => ({
  status: s?.status ?? 'none',
  count: s?.records.length ?? 0,
  canClear: !!s && (s.status === 'ready' || s.status === 'clearing') && req.can('users:manage') && !(await isPlatformAdmin(req)),
});

router.get('/sample-data', withAuth(null, NoBody, async (req) => {
  let s = await getSampleState();
  if (s?.status === 'pending' && (await moveSampleState('pending', 'seeding'))) {
    try { await seedSampleData(await seeder(req)); }
    catch (e) { console.error('sample data: seeding stopped part way; keeping what was made', e); }
    await moveSampleState('seeding', 'ready');
    s = await getSampleState();
  } else if (s?.status === 'seeding') {
    // Someone else is making them. If that stopped (a timeout) long ago, settle on whatever was made.
    if (await moveSampleState('seeding', 'ready', new Date(Date.now() - STALE_MS).toISOString())) s = await getSampleState();
  }
  return present(req, s);
}));

const REMOVE_ORDER: [SampleKind, Handler, string][] = [
  ['project_task', projects, '/project-tasks'], ['project', projects, '/projects'], ['note', notes, '/notes'], ['activity', activities, '/activities'],
  ['deal', deals, '/deals'], ['lead', leads, '/leads'], ['contact', contacts, '/contacts'], ['organization', contacts, '/organizations'],
];

router.delete('/sample-data', withAuth('users:manage', NoBody, async (req) => {
  if (await isPlatformAdmin(req)) throw forbidden('The platform company has no sample data');
  const s = await getSampleState();
  if (!s || s.status === 'cleared') return present(req, s);
  if (s.status === 'pending' || s.status === 'seeding') throw conflict('The sample data is still being set up. Try again in a minute.');
  // A clear that stopped part way stays "clearing" and may simply be run again: removing a record twice is a no-op.
  if (s.status === 'ready' && !(await moveSampleState('ready', 'clearing'))) {
    const now = await getSampleState();
    if (now?.status !== 'clearing') return present(req, now);
  }
  const failed: SampleRecord[] = [];
  for (const [kind, h, path] of REMOVE_ORDER) {
    for (const rec of s.records.filter((r) => r.kind === kind)) {
      try { await api(h, req.ctx, 'DELETE', `${path}/${rec.id}`); }
      catch (e) { if ((e as { status?: number }).status !== 404) { console.error('sample data: could not remove', rec, e); failed.push(rec); } }
    }
  }
  await revertSampleStats(s.records);
  if (failed.length) throw new HttpError('internal', `${failed.length} sample records could not be removed. Try again.`);
  await moveSampleState('clearing', 'cleared');
  return present(req, await getSampleState());
}));

export const handler = router.handle;
