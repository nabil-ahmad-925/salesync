import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { activityRepo, calendarAccountRepo, emailAccountRepo, schedulingRepo, userRepo } from '../../shared/db/repos';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../../shared/db/client';
import { transact } from '../../shared/db/tx';
import { newId, nowIso } from '../../shared/db/util';
import { badRequest, forbidden, HttpError, notFound, conflict } from '../../shared/http/errors';
import { ConnectUrlInput, ImapConnectInput, OAuthCallbackInput, PublicCalendarAccount, PublicEmailAccount, type CalendarAccount, type EmailAccount, StartSyncInput } from '../../shared/types/accounts';
import { CreateSchedulingLinkInput, SchedulingLink, isTimeZone } from '../../shared/types/scheduling';
import { buildConnectUrl, exchangeCode, scopesFor, type OAuthProvider } from '../../shared/integrations/oauth';
import { calendarProviderFor, mailProviderFor } from '../../shared/integrations';
import { toLocalParts } from '../../shared/domain/calendar-sync';
import { encryptSecret } from '../../shared/services';
import type { StoredCredentials } from '../../shared/integrations/types';

const router = createRouter();
const provider = (req: Req): OAuthProvider => {
  const p = req.params.provider;
  if (p !== 'google' && p !== 'microsoft') throw badRequest('Unsupported provider. Use google or microsoft');
  return p;
};
const anyOwn = ['calendar:own', 'inbox:own'] as const;
// An over-long id would exceed the database key limit (a 500); no record can have one.
const idParam = (req: Req, what: string): string => {
  const id = req.params.id!;
  if (id.length > 64) throw notFound(what);
  return id;
};
async function assertSlugFree(slug: string, exceptId?: string): Promise<void> {
  const all = await schedulingRepo.all('TYPE#SCHEDULING_LINK', { index: 'GSI2' });
  if (all.some((s) => s.id !== exceptId && s.slug === slug)) throw badRequest('That slug is taken');
}

// A disconnected calendar leaves this note behind, so connecting the same one again picks up where it left off:
// activities and waiting removals still point at the old account.
const disconnectedKey = (a: Pick<CalendarAccount, 'ownerId' | 'provider' | 'address'>) => ({ PK: `CALOFF#${a.ownerId}#${a.provider}#${a.address.toLowerCase()}`, SK: 'META' });
async function restoreCalendar(a: Pick<CalendarAccount, 'ownerId' | 'provider' | 'address'>, patch: Partial<CalendarAccount>): Promise<CalendarAccount | null> {
  const note = await doc.send(new GetCommand({ TableName: tables.calendarAccounts, Key: disconnectedKey(a) }));
  const old = note.Item ? await calendarAccountRepo.get(note.Item.accountId as string, { includeDeleted: true }) : null;
  if (!old?.deletedAt || old.ownerId !== a.ownerId) return null;
  const next: CalendarAccount = { ...old, ...patch, updatedAt: nowIso(), deletedAt: null };
  await transact([calendarAccountRepo.buildPut(next, 'attribute_exists(pk)')]);
  return next;
}

router.post('/integrations/{provider}/connect-url', withAuth([...anyOwn], ConnectUrlInput, async (req, body) => {
  const p = provider(req);
  const state = Buffer.from(JSON.stringify({ u: req.ctx.userId, k: body.kinds, n: newId() })).toString('base64url');
  return { url: await buildConnectUrl(p, body.kinds, body.redirectUri, state, body.loginHint) };
}));

                                                                                                                                          
router.post('/integrations/{provider}/callback', withAuth([...anyOwn], OAuthCallbackInput, async (req, body) => {
  const p = provider(req);
  let state: { u: string; k: ('mail' | 'calendar')[] };
  try { state = JSON.parse(Buffer.from(body.state, 'base64url').toString('utf8')); } catch { throw badRequest('Invalid state'); }
  if (!state || typeof state.u !== 'string' || !Array.isArray(state.k)) throw badRequest('Invalid state');
  if (state.u !== req.ctx.userId) throw forbidden('This sign-in was started by another user');
  if (body.isShared && !req.can('settings:manage')) throw forbidden('Only admins and managers can connect a shared mailbox');
  const wantMail = state.k.includes('mail'); const wantCal = state.k.includes('calendar');
  if (wantMail && !req.can('inbox:own')) throw forbidden('Your role has no Sales Inbox');
  if (wantCal && !req.can('calendar:own')) throw forbidden('Your role has no calendar');
  const tok = await exchangeCode(p, body.code, body.redirectUri);
  const credentialsEnc = await encryptSecret(JSON.stringify({ provider: p, refreshToken: tok.refreshToken } satisfies StoredCredentials));
  const now = nowIso();
  const out: { email?: unknown; calendar?: unknown } = {};
  if (wantMail) {
    const existing = (await emailAccountRepo.all('TYPE#EMAIL_ACCOUNT', { index: 'GSI2' })).find((a) => a.address === tok.email && a.provider === p);
    const base = { credentialsEnc, scopes: scopesFor(p, ['mail']), status: 'connected' as const, statusMessage: null };
    const acct: EmailAccount = existing ? await emailAccountRepo.update(existing.id, { ...base, ...(existing.ownerId === req.ctx.userId ? { isShared: body.isShared } : {}) })
      : await emailAccountRepo.create({ id: newId(), ownerId: req.ctx.userId, provider: p, address: tok.email, isShared: body.isShared, ...base, syncCursor: null, lastSyncAt: null, visibility: 'private', setupPending: true, syncSince: null, syncFolders: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null });
    out.email = PublicEmailAccount.parse(acct);
  }
  if (wantCal) {
    const existing = (await calendarAccountRepo.all('TYPE#CALENDAR_ACCOUNT', { index: 'GSI2' })).find((a) => a.address === tok.email && a.provider === p);
    const base = { credentialsEnc, status: 'connected' as const, statusMessage: null };
    const acct: CalendarAccount = existing ? await calendarAccountRepo.update(existing.id, base)
      : await restoreCalendar({ ownerId: req.ctx.userId, provider: p, address: tok.email }, { ...base, isShared: body.isShared })
      ?? await calendarAccountRepo.create({ id: newId(), ownerId: req.ctx.userId, provider: p, address: tok.email, isShared: body.isShared, ...base, calendarId: 'primary', syncToken: null, lastSyncAt: null, ownerTimezone: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null });
    out.calendar = PublicCalendarAccount.parse(acct);
  }
  return out;
}));

// A newly connected mailbox waits here until its owner has chosen what to sync.
async function ownMailbox(req: Req) {
  const acct = await emailAccountRepo.require(idParam(req, 'account'), 'account');
  if (acct.ownerId !== req.ctx.userId) throw forbidden('Only the person who connected this mailbox can set it up');
  return acct;
}
router.get('/integrations/accounts/{id}/folders', withAuth('inbox:own', NoBody, async (req) => ({ items: await (await mailProviderFor(await ownMailbox(req))).listFolders() })));
router.post('/integrations/accounts/{id}/start-sync', withAuth('inbox:own', StartSyncInput, async (req, body) => {
  const acct = await ownMailbox(req);
  if (!acct.setupPending) throw conflict('This mailbox is already syncing');
  const next = await emailAccountRepo.update(acct.id, { visibility: body.visibility, syncFolders: body.folders, syncSince: new Date(Date.now() - body.pastDays * 86_400_000).toISOString(), setupPending: false });
  return PublicEmailAccount.parse(next);
}));

router.post('/integrations/imap', withAuth([...anyOwn], ImapConnectInput, async () => {
                                                                                                        
  throw new HttpError('not_implemented', 'IMAP and SMTP accounts are not available yet. Connect Google or Microsoft');
}));

                                                                               
router.get('/integrations/accounts', withAuth([...anyOwn], NoBody, async (req) => {
  const visible = <T extends { ownerId: string; isShared: boolean }>(a: T) => a.ownerId === req.ctx.userId || a.isShared;
  const [mail, cal] = await Promise.all([emailAccountRepo.all('TYPE#EMAIL_ACCOUNT', { index: 'GSI2' }), calendarAccountRepo.all('TYPE#CALENDAR_ACCOUNT', { index: 'GSI2' })]);
  return { emailAccounts: mail.filter(visible).map((a) => PublicEmailAccount.parse(a)), calendarAccounts: cal.filter(visible).map((a) => PublicCalendarAccount.parse(a)) };
}));
router.delete('/integrations/accounts/{id}', withAuth([...anyOwn], NoBody, async (req) => {
  const id = idParam(req, 'account');
  const mailbox = await emailAccountRepo.get(id);
  const calendar = mailbox ? null : await calendarAccountRepo.get(id);
  const acct = mailbox ?? calendar;
  if (!acct) throw notFound('account');
  if (acct.ownerId !== req.ctx.userId && !req.can('settings:manage')) throw forbidden();
  await transact(calendar
    ? [calendarAccountRepo.buildSoftDelete(calendar), { Put: { TableName: tables.calendarAccounts, Item: { ...disconnectedKey(calendar), accountId: calendar.id, entityType: 'DisconnectedCalendar', schemaVersion: 1 } } }]
    : [emailAccountRepo.buildSoftDelete(mailbox!)]);
  return { ok: true };
}));

                                                                                                                                
router.get('/calendar/events', withAuth('calendar:own', NoBody, async (req) => {
  if (!req.can('activities:read')) throw forbidden('Your role cannot see activities');
  const { from, to } = req.query;
  if (!from || !to) throw badRequest('from and to are required (YYYY-MM-DD)');
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) throw badRequest('from and to must be real dates (YYYY-MM-DD)');
  if (from > to) throw badRequest('from must not be after to');
  return activityRepo.query({ index: 'GSI1', pk: `OWNER#${req.ctx.userId}#ACT`, skBetween: [from, `${to}~`], limit: 100, cursor: req.query.cursor, filter: (a) => !a.calendarEventRemoved });
}));

                                                                                                      
router.get('/scheduling-links', withAuth('calendar:own', NoBody, async (req) => schedulingRepo.query({ index: 'GSI1', pk: `OWNER#${req.ctx.userId}#SCHED`, limit: 100 })));
router.post('/scheduling-links', withAuth('calendar:own', CreateSchedulingLinkInput, async (req, b) => {
  const now = nowIso();
  await assertSlugFree(b.slug);
  return schedulingRepo.create(SchedulingLink.parse({ bufferMinutes: 0, minNoticeHours: 4, maxDaysAhead: 30, isActive: true, ...b, id: newId(), ownerId: req.ctx.userId, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}, { status: 201 }));
router.patch('/scheduling-links/{id}', withAuth('calendar:own', CreateSchedulingLinkInput.partial(), async (req, b) => {
  const s = await schedulingRepo.require(idParam(req, 'scheduling link'), 'scheduling link');
  if (s.ownerId !== req.ctx.userId) throw forbidden();
  if (b.slug !== undefined && b.slug !== s.slug) await assertSlugFree(b.slug, s.id);
  return schedulingRepo.update(s.id, b);
}));
router.delete('/scheduling-links/{id}', withAuth('calendar:own', NoBody, async (req) => {
  const s = await schedulingRepo.require(idParam(req, 'scheduling link'), 'scheduling link');
  if (s.ownerId !== req.ctx.userId) throw forbidden();
  await transact([schedulingRepo.buildSoftDelete(s)]);
  return { ok: true };
}));

function localToUtcMs(dateStr: string, timeStr: string, tz: string): number {
  const targetMs = Date.parse(`${dateStr}T${timeStr}:00Z`);
  let candidate = targetMs;
  for (let i = 0; i < 3; i++) {
    const local = toLocalParts(new Date(candidate).toISOString(), tz);
    const localMs = Date.parse(`${local.date}T${local.time}:00Z`);
    const next = candidate + (targetMs - localMs);
    if (next === candidate) break;
    candidate = next;
  }
  return candidate;
}

function generateSlots(date: string, link: SchedulingLink, busyPeriods: { startIso: string; endIso: string }[]): string[] {
  const tz = link.timezone;
  const duration = link.durationOptions[0] ?? 30;
  const buffer = link.bufferMinutes;
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dayKey = (['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const)[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const windows = link.weeklyHours[dayKey] ?? [];
  const now = Date.now();
  const minNoticeMs = link.minNoticeHours * 60 * 60 * 1000;
  const earliestStart = now + minNoticeMs;
  const busyMs = busyPeriods.map((b) => ({ start: Date.parse(b.startIso), end: Date.parse(b.endIso) }));
  const slots: string[] = [];
  for (const window of windows) {
    const windowStart = localToUtcMs(date, window.start, tz);
    const windowEnd = localToUtcMs(date, window.end, tz);
    let cur = windowStart;
    while (cur + duration * 60_000 <= windowEnd) {
      const slotEnd = cur + duration * 60_000;
      if (cur >= earliestStart && !busyMs.some((b) => cur < b.end && slotEnd > b.start)) {
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(cur));
        const get = (t: string) => parts.find((p) => p.type === t)!.value;
        slots.push(`${get('hour')}:${get('minute')}`);
      }
      cur += (duration + buffer) * 60_000;
    }
  }
  return slots;
}

function isValidCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

router.get('/scheduling-links/{id}/slots', withAuth('calendar:own', NoBody, async (req) => {
  const link = await schedulingRepo.require(idParam(req, 'scheduling link'), 'scheduling link');
  if (link.ownerId !== req.ctx.userId) throw forbidden();
  if (!link.isActive) throw badRequest('This scheduling link is not active');
  if (!isTimeZone(link.timezone)) throw badRequest('This scheduling link has an unknown time zone. Edit it and try again');
  const { date } = req.query;
  if (!date || !isValidCalendarDate(date)) throw badRequest('date is required (YYYY-MM-DD)');
  const dateMs = Date.parse(date + 'T00:00:00Z');
  const nowMs = Date.now();
  if (dateMs < nowMs - 86_400_000) throw badRequest('date is in the past');
  if (dateMs > nowMs + link.maxDaysAhead * 86_400_000) throw badRequest('date is too far ahead');
  const accounts = (await calendarAccountRepo.all('TYPE#CALENDAR_ACCOUNT', { index: 'GSI2' })).filter((a) => a.ownerId === req.ctx.userId && a.status !== 'disconnected');
  if (!accounts.length) throw badRequest('No connected calendar account found');
  const account = accounts[0]!;
  const calendarId = account.calendarId ?? 'primary';
  const provider = await calendarProviderFor(account);
  const dayStartIso = new Date(localToUtcMs(date, '00:00', link.timezone)).toISOString();
  const dayEndIso = new Date(localToUtcMs(date, '23:59', link.timezone) + 60_000).toISOString();
  const prevDate = shiftDate(date, -1);
  const nextDate = shiftDate(date, 1);
  const [providerBusy, ownerActivities, owner] = await Promise.all([
    provider.listBusy(calendarId, dayStartIso, dayEndIso),
    activityRepo.query({ index: 'GSI1', pk: `OWNER#${req.ctx.userId}#ACT`, skBetween: [prevDate, `${nextDate}~`], limit: 300 }),
    userRepo.get(req.ctx.userId),
  ]);
  const ownerTz = owner?.timezone ?? 'UTC';
  const dayStartMs = Date.parse(dayStartIso);
  const dayEndMs = Date.parse(dayEndIso);
  const activityBusy = ownerActivities.items
    .filter((a) => !a.done)
    .map((a) => {
      const startMs = localToUtcMs(a.dueDate, a.dueTime ?? '09:00', ownerTz);
      const endMs = startMs + (a.durationMinutes ?? 30) * 60_000;
      return { startIso: new Date(startMs).toISOString(), endIso: new Date(endMs).toISOString(), startMs, endMs };
    })
    .filter((r) => r.startMs < dayEndMs && r.endMs > dayStartMs);
  const busyPeriods = [...providerBusy, ...activityBusy];
  const duration = link.durationOptions[0] ?? 30;
  return { calendarAccountId: account.id, timezone: link.timezone, duration, slots: generateSlots(date, link, busyPeriods) };
}));

export const handler = router.handle;
