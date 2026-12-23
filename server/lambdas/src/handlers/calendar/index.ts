import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { activityRepo, calendarAccountRepo, emailAccountRepo, schedulingRepo } from '../../shared/db/repos';
import { transact } from '../../shared/db/tx';
import { newId, nowIso } from '../../shared/db/util';
import { badRequest, forbidden, HttpError, notFound } from '../../shared/http/errors';
import { ConnectUrlInput, ImapConnectInput, OAuthCallbackInput, PublicCalendarAccount, PublicEmailAccount, type CalendarAccount, type EmailAccount } from '../../shared/types/accounts';
import { CreateSchedulingLinkInput, SchedulingLink } from '../../shared/types/scheduling';
import { buildConnectUrl, exchangeCode, scopesFor, type OAuthProvider } from '../../shared/integrations/oauth';
import { encryptSecret } from '../../shared/services';
import type { StoredCredentials } from '../../shared/integrations/types';

const router = createRouter();
const provider = (req: Req): OAuthProvider => {
  const p = req.params.provider;
  if (p !== 'google' && p !== 'microsoft') throw badRequest('Unsupported provider. Use google or microsoft');
  return p;
};
const anyOwn = ['calendar:own', 'inbox:own'] as const;

router.post('/integrations/{provider}/connect-url', withAuth([...anyOwn], ConnectUrlInput, async (req, body) => {
  const p = provider(req);
  const state = Buffer.from(JSON.stringify({ u: req.ctx.userId, k: body.kinds, n: newId() })).toString('base64url');
  return { url: await buildConnectUrl(p, body.kinds, body.redirectUri, state) };
}));

                                                                                                                                          
router.post('/integrations/{provider}/callback', withAuth([...anyOwn], OAuthCallbackInput, async (req, body) => {
  const p = provider(req);
  let state: { u: string; k: ('mail' | 'calendar')[] };
  try { state = JSON.parse(Buffer.from(body.state, 'base64url').toString('utf8')); } catch { throw badRequest('Invalid state'); }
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
      : await emailAccountRepo.create({ id: newId(), ownerId: req.ctx.userId, provider: p, address: tok.email, isShared: body.isShared, ...base, syncCursor: null, lastSyncAt: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null });
    out.email = PublicEmailAccount.parse(acct);
  }
  if (wantCal) {
    const existing = (await calendarAccountRepo.all('TYPE#CALENDAR_ACCOUNT', { index: 'GSI2' })).find((a) => a.address === tok.email && a.provider === p);
    const base = { credentialsEnc, status: 'connected' as const, statusMessage: null };
    const acct: CalendarAccount = existing ? await calendarAccountRepo.update(existing.id, base)
      : await calendarAccountRepo.create({ id: newId(), ownerId: req.ctx.userId, provider: p, address: tok.email, isShared: body.isShared, ...base, calendarId: 'primary', syncToken: null, lastSyncAt: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null });
    out.calendar = PublicCalendarAccount.parse(acct);
  }
  return out;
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
  const id = req.params.id!;
  const acct = (await emailAccountRepo.get(id)) ?? (await calendarAccountRepo.get(id));
  if (!acct) throw notFound('account');
  if (acct.ownerId !== req.ctx.userId && !req.can('settings:manage')) throw forbidden();
  const repo = (await emailAccountRepo.get(id)) ? emailAccountRepo : calendarAccountRepo;
  await transact([repo.buildSoftDelete(acct as never)]);
  return { ok: true };
}));

                                                                                                                                
router.get('/calendar/events', withAuth('calendar:own', NoBody, async (req) => {
  const { from, to } = req.query;
  if (!from || !to) throw badRequest('from and to are required (YYYY-MM-DD)');
  return activityRepo.query({ index: 'GSI1', pk: `OWNER#${req.ctx.userId}#ACT`, skBetween: [from, `${to}~`], limit: 100, cursor: req.query.cursor });
}));

                                                                                                      
router.get('/scheduling-links', withAuth('calendar:own', NoBody, async (req) => schedulingRepo.query({ index: 'GSI1', pk: `OWNER#${req.ctx.userId}#SCHED`, limit: 100 })));
router.post('/scheduling-links', withAuth('calendar:own', CreateSchedulingLinkInput, async (req, b) => {
  const now = nowIso();
  if ((await schedulingRepo.all('TYPE#SCHEDULING_LINK', { index: 'GSI2' })).some((s) => s.slug === b.slug)) throw badRequest('That slug is taken');
  return schedulingRepo.create(SchedulingLink.parse({ bufferMinutes: 0, minNoticeHours: 4, maxDaysAhead: 30, isActive: true, ...b, id: newId(), ownerId: req.ctx.userId, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}, { status: 201 }));
router.patch('/scheduling-links/{id}', withAuth('calendar:own', CreateSchedulingLinkInput.partial(), async (req, b) => {
  const s = await schedulingRepo.require(req.params.id!, 'scheduling link');
  if (s.ownerId !== req.ctx.userId) throw forbidden();
  return schedulingRepo.update(s.id, b);
}));
router.delete('/scheduling-links/{id}', withAuth('calendar:own', NoBody, async (req) => {
  const s = await schedulingRepo.require(req.params.id!, 'scheduling link');
  if (s.ownerId !== req.ctx.userId) throw forbidden();
  await transact([schedulingRepo.buildSoftDelete(s)]);
  return { ok: true };
}));

export const handler = router.handle;
