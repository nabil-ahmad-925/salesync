import { z } from 'zod';
import { createRouter, withAuth, NoBody, type Req } from '../../shared/http/router';
import { channelRepo, duplicateRuleRepo, fieldOptionRepo, labelRepo, savedFilterRepo, viewPrefRepo, userRepo } from '../../shared/db/repos';
import { newId, nowIso } from '../../shared/db/util';
import { badRequest, duplicate, forbidden, notFound } from '../../shared/http/errors';
import { CreateChannelInput, CreateFieldOptionInput, CreateLabelInput, CreateSavedFilterInput, PutViewPreferenceInput, ViewPreference, Channel, FieldOption, Label, SavedFilter } from '../../shared/types/config';
import { transact, type TxItem } from '../../shared/db/tx';
import { DUPLICATE_FIELDS, defaultDuplicateRules, validateDuplicateRules } from '../../shared/domain/duplicates';
import { DuplicateEntityType, DuplicateRuleSet, PutDuplicateRulesInput } from '../../shared/types/duplicate-rules';

const router = createRouter();
const audit = (req: Req) => { const now = nowIso(); return { id: newId(), createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null }; };

// An over-long id would exceed the database key limit (a 500); no record can have one.
const idParam = (req: Req): string => {
  const id = req.params.id!;
  if (id.length > 64) throw notFound('record');
  return id;
};
const VIEW_KEY = /^[a-z0-9._-]{1,60}$/i;

interface ConfigRepo<E> {
  all(pk: string, opts?: { index?: 'GSI2' }): Promise<E[]>;
  require(id: string, what?: string): Promise<E>;
  create(e: E): Promise<E>;
  update(id: string, patch: Record<string, unknown>): Promise<E>;
  buildSoftDelete(e: E): TxItem;
}
                                                                                         
function crud<E extends { id: string }, C extends z.ZodObject<z.ZodRawShape>>(
  path: string, repo: ConfigRepo<E>, pk: string, createSchema: C,
  build: (req: Req, body: z.infer<C>) => E | Promise<E>, sort: (a: E, b: E) => number, index?: 'GSI2',
  checkUpdate?: (id: string, patch: Record<string, unknown>) => Promise<void>,
) {
  router.get(`/${path}`, withAuth('settings:read', NoBody, async () => ({ items: (await repo.all(pk, index ? { index } : undefined)).sort(sort) })));
  router.post(`/${path}`, withAuth('settings:manage', createSchema, async (req, body) => repo.create(await build(req, body as z.infer<C>)), { status: 201 }));
  router.patch(`/${path}/{id}`, withAuth('settings:manage', createSchema.partial(), async (req, body) => {
    const id = idParam(req);
    await repo.require(id);
    await checkUpdate?.(id, body as Record<string, unknown>);
    return repo.update(id, body as Record<string, unknown>);
  }));
  router.delete(`/${path}/{id}`, withAuth('settings:manage', NoBody, async (req) => {
    await transact([repo.buildSoftDelete(await repo.require(idParam(req)))]);
    return { ok: true };
  }));
}
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
const byOrder = (a: { order: number }, b: { order: number }) => a.order - b.order;

crud('labels', labelRepo, 'CONFIG#LABEL', CreateLabelInput, (req, b: z.infer<typeof CreateLabelInput>) =>
  Label.parse({ ...audit(req), name: b.name, color: b.color ?? '#64748b', entityTypes: b.entityTypes ?? ['contact', 'organization', 'lead', 'deal'] }), byName);

crud('channels', channelRepo, 'CONFIG#CHANNEL', CreateChannelInput, async (req, b: z.infer<typeof CreateChannelInput>) => {
  const all = await channelRepo.all('CONFIG#CHANNEL');
  if (all.some((c) => c.key === b.key)) throw duplicate(`A channel with key "${b.key}" already exists`);
  return Channel.parse({ ...audit(req), key: b.key, name: b.name, color: b.color ?? '#0ea5e9', order: b.order ?? all.length, isActive: b.isActive ?? true });
}, byOrder, undefined, async (id, patch) => {
  if (patch.key === undefined) return;
  if ((await channelRepo.all('CONFIG#CHANNEL')).some((c) => c.id !== id && c.key === patch.key)) throw duplicate(`A channel with key "${patch.key}" already exists`);
});

crud('field-options', fieldOptionRepo, 'CONFIG#FIELDOPT', CreateFieldOptionInput, async (req, b: z.infer<typeof CreateFieldOptionInput>) => {
  const same = (await fieldOptionRepo.all('CONFIG#FIELDOPT')).filter((o) => o.fieldKey === b.fieldKey);
  return FieldOption.parse({ ...audit(req), fieldKey: b.fieldKey, label: b.label, color: b.color ?? '#64748b', order: b.order ?? same.length, isActive: b.isActive ?? true });
}, byOrder);

const duplicateEntity = (raw?: string) => {
  const parsed = DuplicateEntityType.safeParse(raw);
  if (!parsed.success) throw badRequest('entityType must be contact or organization');
  return parsed.data;
};

router.get('/duplicate-rules/fields', withAuth('settings:read', NoBody, async (req) => {
  const entityType = duplicateEntity(req.query.entityType);
  return { entityType, items: DUPLICATE_FIELDS[entityType] };
}));
router.get('/duplicate-rules', withAuth('settings:read', NoBody, async (req) => {
  const entityType = duplicateEntity(req.query.entityType);
  return await duplicateRuleRepo.get(entityType) ?? defaultDuplicateRules(entityType);
}));
router.put('/duplicate-rules', withAuth('settings:manage', PutDuplicateRulesInput, async (req, body) => {
  const entityType = duplicateEntity(req.query.entityType);
  validateDuplicateRules(entityType, body.rules);
  const existing = await duplicateRuleRepo.get(entityType);
  const now = nowIso();
  if (existing) return duplicateRuleRepo.update(entityType, { skipEmptyFields: body.skipEmptyFields, rules: body.rules });
  return duplicateRuleRepo.create(DuplicateRuleSet.parse({
    id: entityType, entityType, skipEmptyFields: body.skipEmptyFields, rules: body.rules,
    createdAt: now, updatedAt: now, createdBy: req.ctx.userId, deletedAt: null,
  }));
}));

                                                                                        
                                                                              

                                                                                                 
router.get('/saved-filters', withAuth(null, NoBody, async (req) => {
  const all = await savedFilterRepo.all('CONFIG#FILTER');
  return { items: all.filter((f) => (f.isShared || f.ownerId === req.ctx.userId) && (!req.query.entityType || f.entityType === req.query.entityType)) };
}));
router.post('/saved-filters', withAuth(null, CreateSavedFilterInput, async (req, b) =>
  savedFilterRepo.create(SavedFilter.parse({ ...audit(req), name: b.name, entityType: b.entityType, ownerId: req.ctx.userId, isShared: b.isShared ?? false, match: b.match ?? 'all', conditions: b.conditions })), { status: 201 }));
router.patch('/saved-filters/{id}', withAuth(null, CreateSavedFilterInput.partial(), async (req, b) => {
  const f = await savedFilterRepo.require(idParam(req), 'saved filter');
  if (f.ownerId !== req.ctx.userId && !req.can('settings:manage')) throw forbidden();
  return savedFilterRepo.update(f.id, b);
}));
router.delete('/saved-filters/{id}', withAuth(null, NoBody, async (req) => {
  const f = await savedFilterRepo.require(idParam(req), 'saved filter');
  if (f.ownerId !== req.ctx.userId && !req.can('settings:manage')) throw forbidden();
  await transact([savedFilterRepo.buildSoftDelete(f)]);
  return { ok: true };
}));

                                               
const viewDefaults = (userId: string, viewKey: string): ViewPreference => ({ userId, viewKey, columns: [], sortBy: null, sortDirection: null, dealCardFields: [], lastPipelineId: null, activeFilterId: null });
router.get('/view-preferences/{key}', withAuth(null, NoBody, async (req) => {
  if (!VIEW_KEY.test(req.params.key!)) throw badRequest('Invalid view key');
  const found = await viewPrefRepo.get(`${req.ctx.userId}|${req.params.key}`);
  const { id: _id, ...pref } = found ?? { id: '', ...viewDefaults(req.ctx.userId, req.params.key!) };
  void _id;
  return pref;
}));
router.put('/view-preferences/{key}', withAuth(null, PutViewPreferenceInput, async (req, body) => {
  const key = req.params.key!;
  if (!VIEW_KEY.test(key)) throw badRequest('Invalid view key');
  const id = `${req.ctx.userId}|${key}`;
  const next = ViewPreference.extend({ id: z.string() }).parse({ ...viewDefaults(req.ctx.userId, key), ...((await viewPrefRepo.get(id)) ?? {}), ...body, userId: req.ctx.userId, viewKey: key, id });
                                                                           
  const item = viewPrefRepo.buildPut(next, 'attribute_exists(pk) OR attribute_not_exists(pk)');
  await transact([item]);
  const { id: _i, ...pref } = next; void _i;
  return pref;
}));
router.get('/users-directory', withAuth(null, NoBody, async () => {
  const users = await userRepo.all('TYPE#USER', { index: 'GSI2' });
  return { items: users.filter((u) => u.isActive).map((u) => ({ id: u.id, name: u.name, email: u.email, avatarUrl: u.avatarUrl })) };
}));

export const handler = router.handle;
