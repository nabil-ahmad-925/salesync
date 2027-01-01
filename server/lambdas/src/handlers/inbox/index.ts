import { z } from 'zod';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { contactRepo, orgRepo, leadRepo, dealRepo, draftRepo, emailAccountRepo, templateRepo, threadRepo } from '../../shared/db/repos';
import { doc, tables } from '../../shared/db/client';
import { bump, transact } from '../../shared/db/tx';
import { listChildIds, syncRelations } from '../../shared/db/relations';
import { decodeCursor, encodeCursor, newId, nowIso } from '../../shared/db/util';
import { pageLimit, slicePage } from '../../shared/http/list';
import { badRequest, forbidden, notFound } from '../../shared/http/errors';
import { CreateDraftInput, CreateTemplateInput, EmailDraft, EmailMessage, EmailTemplate, LinkThreadInput, UpdateDraftInput, UpdateTemplateInput, type EmailThread } from '../../shared/types/email';
import { emptyLinks, Id, type RecordLinks } from '../../shared/types/primitives';
import type { Permission } from '../../shared/types/permissions';
import { enqueueSend, getObjectText } from '../../shared/services';
import { assertLinksWithinLimit, linkParents } from '../../shared/domain/mail';

const router = createRouter();
const PERM = 'inbox:own' as const;

async function accessibleAccounts(req: Req) {
  return (await emailAccountRepo.all('TYPE#EMAIL_ACCOUNT', { index: 'GSI2' })).filter((a) => a.ownerId === req.ctx.userId || a.isShared);
}

const idParam = (req: Req, what: string): string => {
  const id = req.params.id!;
  if (!Id.safeParse(id).success) throw notFound(what);
  return id;
};
const queryId = (v: string | undefined, name: string): string | undefined => {
  if (v === undefined || v === '') return undefined;
  if (!Id.safeParse(v).success) throw badRequest(`${name} is not a valid id`);
  return v;
};

const LINK_PERMISSION: Record<keyof RecordLinks, Permission> = {
  contactIds: 'contacts:read', organizationIds: 'organizations:read', leadIds: 'leads:read', dealIds: 'deals:read',
};
const canSee = (req: Req, t: Pick<EmailThread, 'ownerId' | 'accountId' | 'links'>, shared: Set<string>) => {
  if (t.ownerId === req.ctx.userId || shared.has(t.accountId)) return true;
  return (Object.keys(LINK_PERMISSION) as (keyof RecordLinks)[]).some((k) => t.links[k].length > 0 && req.can(LINK_PERMISSION[k]));
};
// Changing a thread (archiving) needs the mailbox itself: your own, or one shared with you. Reading a linked CRM record is enough to SEE a thread, not to move it.
const hasMailbox = (req: Req, t: Pick<EmailThread, 'ownerId' | 'accountId'>, shared: Set<string>) => t.ownerId === req.ctx.userId || shared.has(t.accountId);
// A private mailbox's mail stays with its owner, even when it is linked to records others can see.
const privateToOthers = async (req: Req) => new Set((await emailAccountRepo.all('TYPE#EMAIL_ACCOUNT', { index: 'GSI2' })).filter((a) => a.visibility === 'private' && !a.isShared && a.ownerId !== req.ctx.userId).map((a) => a.id));
const sharedIds = async (req: Req) => new Set((await accessibleAccounts(req)).filter((a) => a.isShared || a.ownerId === req.ctx.userId).map((a) => a.id));

const LINK_REPOS = { contactIds: contactRepo, organizationIds: orgRepo, leadIds: leadRepo, dealIds: dealRepo } as const;
const LINK_NAME: Record<keyof RecordLinks, string> = { contactIds: 'contact', organizationIds: 'organization', leadIds: 'lead', dealIds: 'deal' };
async function validateLinks(req: Req, links: RecordLinks, source: string): Promise<void> {
  assertLinksWithinLimit(links, source);
  for (const k of Object.keys(LINK_REPOS) as (keyof RecordLinks)[]) {
    const ids = links[k];
    if (!ids.length) continue;
    if (!req.can(LINK_PERMISSION[k])) throw forbidden();
    const found = await (LINK_REPOS[k].getMany as (ids: string[]) => Promise<{ id: string }[]>)(ids);
    if (found.length !== new Set(ids).size) throw notFound(LINK_NAME[k]);
  }
}

router.get('/inbox/threads', withAuth(PERM, NoBody, async (req) => {
  const accounts = await accessibleAccounts(req);
  const limit = pageLimit(req.query);
  const dealId = queryId(req.query.dealId, 'dealId'); const leadId = queryId(req.query.leadId, 'leadId');
  const contactId = queryId(req.query.contactId, 'contactId'); const organizationId = queryId(req.query.organizationId, 'organizationId');
  const accountParam = queryId(req.query.accountId, 'accountId');
  const linkTo = dealId ? { type: 'DEAL' as const, id: dealId, perm: 'deals:read' as const } : leadId ? { type: 'LEAD' as const, id: leadId, perm: 'leads:read' as const }
    : contactId ? { type: 'CONTACT' as const, id: contactId, perm: 'contacts:read' as const } : organizationId ? { type: 'ORG' as const, id: organizationId, perm: 'organizations:read' as const } : null;
  if (linkTo) {
    if (!req.can(linkTo.perm)) throw forbidden();
    const ids = await listChildIds(linkTo, 'THREAD#', { limit, cursor: req.query.cursor, forward: false });
    const hidden = await privateToOthers(req);
    return { items: (await threadRepo.getMany(ids.items)).filter((t) => !hidden.has(t.accountId)).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt)), nextCursor: ids.nextCursor };
  }
  const folder = req.query.folder ?? 'inbox';
  const accountId = accountParam ?? accounts[0]?.id;
  if (!accountId || !accounts.some((a) => a.id === accountId)) return { items: [] };
  if (folder === 'sent') {
    const start = decodeCursor(req.query.cursor);
    const res = await doc.send(new QueryCommand({ TableName: tables.emailMessages, IndexName: 'GSI4', KeyConditionExpression: 'GSI4PK = :p', ExpressionAttributeValues: { ':p': `SENT#${accountId}` }, ScanIndexForward: false, Limit: limit, ExclusiveStartKey: start }))
      .catch((e: { name?: string }) => { throw start && e.name === 'ValidationException' ? badRequest('Invalid cursor') : e; });
    return { items: (res.Items ?? []).map((i) => EmailMessage.parse(i)), nextCursor: encodeCursor(res.LastEvaluatedKey) };
  }
  if (folder !== 'inbox' && folder !== 'archive') throw badRequest('folder must be inbox, archive or sent (drafts and outbox are under /inbox/drafts)');
  return threadRepo.query({ index: 'GSI4', pk: `THREAD#${accountId}#${folder}`, limit, cursor: req.query.cursor, forward: false });
}));

router.get('/inbox/threads/{id}', withAuth(PERM, NoBody, async (req) => {
  const thread = await threadRepo.require(idParam(req, 'thread'), 'thread');
  if (!canSee(req, thread, await sharedIds(req)) || (await privateToOthers(req)).has(thread.accountId)) throw forbidden('This thread is private to its mailbox');
  const res = await doc.send(new QueryCommand({ TableName: tables.emailMessages, KeyConditionExpression: 'PK = :p AND begins_with(SK, :m)', ExpressionAttributeValues: { ':p': `THREAD#${thread.id}`, ':m': 'MSG#' } }));
  const messages = await Promise.all((res.Items ?? []).map(async (i) => ({ ...EmailMessage.parse(i), bodyHtml: await getObjectText(String(i.bodyS3Key)).catch(() => '') })));
  if (thread.isUnread && (thread.ownerId === req.ctx.userId)) await threadRepo.update(thread.id, { isUnread: false });
  return { thread, messages };
}));

router.post('/inbox/threads/{id}/link', withAuth(PERM, LinkThreadInput, async (req, body) => {
  const thread = await threadRepo.require(idParam(req, 'thread'), 'thread');
  if (!canSee(req, thread, await sharedIds(req)) || (await privateToOthers(req)).has(thread.accountId)) throw forbidden();
  await validateLinks(req, body.links, 'thread link');
  const { item, next } = threadRepo.buildUpdate(thread, { links: body.links });
  const added = body.links.dealIds.filter((d) => !thread.links.dealIds.includes(d));
  const removed = thread.links.dealIds.filter((d) => !body.links.dealIds.includes(d));
  await transact([item, ...(await syncRelations(`THREAD#${thread.id}`, linkParents(body.links))),
    ...added.map((d) => bump(`DEAL#${d}`, { emailMessagesCount: thread.messageCount })), ...removed.map((d) => bump(`DEAL#${d}`, { emailMessagesCount: -thread.messageCount }))]);
  return next;
}));
router.post('/inbox/threads/{id}/archive', withAuth(PERM, z.object({ archive: z.boolean().default(true) }), async (req, body) => {
  const thread = await threadRepo.require(idParam(req, 'thread'), 'thread');
  if (!hasMailbox(req, thread, await sharedIds(req))) throw forbidden('Only people who can use this mailbox can archive its threads');
  return threadRepo.update(thread.id, { folder: body.archive ? 'archive' : 'inbox' });
}));

async function assertTemplateUsable(req: Req, templateId: string | null | undefined): Promise<void> {
  if (!templateId) return;
  const t = await templateRepo.get(templateId);
  if (!t || (!t.isShared && t.ownerId !== req.ctx.userId)) throw notFound('template');
}

router.get('/inbox/drafts', withAuth(PERM, NoBody, async (req) => {
  const statuses = req.query.box === 'outbox' ? ['queued', 'sending', 'failed'] : ['draft'];
  const accountId = queryId(req.query.accountId, 'accountId');
  // The Outbox mixes three statuses, each kept apart in the index, so one person's waiting mail is put in order here.
  const lists = await Promise.all(statuses.map((s) => draftRepo.all(`DRAFT#${req.ctx.userId}#${s}`, { index: 'GSI4', filter: (d) => !accountId || d.accountId === accountId })));
  return slicePage(lists.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)), req.query);
}));
router.post('/inbox/drafts', withAuth(PERM, CreateDraftInput, async (req, body) => {
  const acct = (await accessibleAccounts(req)).find((a) => a.id === body.accountId);
  if (!acct) throw forbidden('You cannot send from that mailbox');
  if (body.links) await validateLinks(req, body.links, 'draft');
  await assertTemplateUsable(req, body.templateId);
  const now = nowIso();
  return draftRepo.create(EmailDraft.parse({ ...body, links: body.links ?? emptyLinks(), id: newId(), authorId: req.ctx.userId, status: 'draft', error: null, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}, { status: 201 }));
router.get('/inbox/drafts/{id}', withAuth(PERM, NoBody, async (req) => {
  const d = await draftRepo.require(idParam(req, 'draft'), 'draft');
  if (d.authorId !== req.ctx.userId) throw forbidden();
  return d;
}));
router.patch('/inbox/drafts/{id}', withAuth(PERM, UpdateDraftInput, async (req, body) => {
  const d = await draftRepo.require(idParam(req, 'draft'), 'draft');
  if (d.authorId !== req.ctx.userId) throw forbidden();
  if (d.status !== 'draft' && d.status !== 'failed') throw badRequest('This message is already in the outbox');
  if (body.links) await validateLinks(req, body.links, 'draft');
  await assertTemplateUsable(req, body.templateId);
  const patch = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
  return draftRepo.update(d.id, { ...patch, status: 'draft', error: null });
}));
router.delete('/inbox/drafts/{id}', withAuth(PERM, NoBody, async (req) => {
  const d = await draftRepo.require(idParam(req, 'draft'), 'draft');
  if (d.authorId !== req.ctx.userId) throw forbidden();
  if (d.status === 'sending') throw badRequest('This message is being sent');
  await transact([draftRepo.buildSoftDelete(d)]);
  return { ok: true };
}));

router.post('/inbox/drafts/{id}/send', withAuth(PERM, NoBody, async (req) => {
  const d = await draftRepo.require(idParam(req, 'draft'), 'draft');
  if (d.authorId !== req.ctx.userId) throw forbidden();
  if (d.status !== 'draft' && d.status !== 'failed') throw badRequest('This message was already sent to the outbox');
  if (!d.to.length) throw badRequest('Add at least one recipient');
  if (!(await accessibleAccounts(req)).some((a) => a.id === d.accountId)) throw forbidden('You can no longer send from that mailbox');
  const queued = await draftRepo.update(d.id, { status: 'queued', error: null, ...(d.status === 'failed' ? { sendStartedAt: null } : {}) });
  if (!d.scheduledAt || Date.parse(d.scheduledAt) <= Date.now()) await enqueueSend(d.id);
  return queued;
}));

// With a limit: one page, newest first. Without one: every template by name, which is what the picker in New email needs.
router.get('/email-templates', withAuth(PERM, NoBody, async (req) => {
  const { show = 'all', cursor } = req.query;
  if (!['all', 'mine', 'shared'].includes(show)) throw badRequest('show must be all, mine or shared');
  const needle = (req.query.q ?? '').trim().toLowerCase();
  const filter = (t: EmailTemplate) => (show === 'mine' ? t.ownerId === req.ctx.userId : t.isShared || (show === 'all' && t.ownerId === req.ctx.userId))
    && (!needle || `${t.name} ${t.subject}`.toLowerCase().includes(needle));
  const list = { index: 'GSI2' as const, filter };
  if (!req.query.limit) return { items: (await templateRepo.all('TYPE#TEMPLATE', list)).sort((a, b) => a.name.localeCompare(b.name)) };
  const page = await templateRepo.query({ ...list, pk: 'TYPE#TEMPLATE', forward: false, limit: pageLimit(req.query), cursor });
  return { items: page.items, nextCursor: page.nextCursor ?? null };
}));
router.post('/email-templates', withAuth(PERM, CreateTemplateInput, async (req, b) => {
  const now = nowIso();
  return templateRepo.create(EmailTemplate.parse({ ...b, id: newId(), ownerId: req.ctx.userId, createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }));
}, { status: 201 }));
router.patch('/email-templates/{id}', withAuth(PERM, UpdateTemplateInput, async (req, b) => {
  const t = await templateRepo.require(idParam(req, 'template'), 'template');
  if (t.ownerId !== req.ctx.userId) throw forbidden();
  return templateRepo.update(t.id, b);
}));
router.delete('/email-templates/{id}', withAuth(PERM, NoBody, async (req) => {
  const t = await templateRepo.require(idParam(req, 'template'), 'template');
  if (t.ownerId !== req.ctx.userId) throw forbidden();
  await transact([templateRepo.buildSoftDelete(t)]);
  return { ok: true };
}));

export const handler = router.handle;
