import { z } from 'zod';
import { Id, Audit } from './primitives';

export const EntityKind = z.enum(['contact', 'organization', 'lead', 'deal']);
export const Label = z.object({
  id: Id, name: z.string().min(1).max(40), color: z.string(), entityTypes: z.array(EntityKind),
}).merge(Audit);
export const Channel = z.object({
  id: Id, key: z.string().regex(/^[a-z0-9_]{2,30}$/), name: z.string().min(1).max(60), color: z.string(),
  order: z.number().int().nonnegative(), isActive: z.boolean(),
}).merge(Audit);
export const FIELD_KEYS = ['contact.status', 'organization.industry'] as const;
export const FieldOption = z.object({
  id: Id, fieldKey: z.enum(FIELD_KEYS), label: z.string().min(1).max(80), color: z.string(),
  order: z.number().int().nonnegative(), isActive: z.boolean(),
}).merge(Audit);
export const FilterCondition = z.object({
  field: z.string(),
  operator: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'is_empty', 'is_not_empty']),
  value: z.unknown().optional(),
});
export const SavedFilter = z.object({
  id: Id, name: z.string().min(1).max(80), entityType: z.enum(['contact', 'organization', 'lead', 'deal', 'activity']),
  ownerId: Id, isShared: z.boolean(), match: z.enum(['all', 'any']), conditions: z.array(FilterCondition).max(20),
}).merge(Audit);
export const ViewPreference = z.object({
  userId: Id.or(z.string()), viewKey: z.string().min(1).max(60),
  columns: z.array(z.object({ key: z.string(), visible: z.boolean(), width: z.number().optional() })),
  sortBy: z.string().nullable(), sortDirection: z.enum(['asc', 'desc']).nullable(),
  dealCardFields: z.array(z.string()), lastPipelineId: Id.nullable(), activeFilterId: Id.nullable(),
});

const stripped = { id: true, createdAt: true, updatedAt: true, createdBy: true, deletedAt: true } as const;
// Rules for what a client sends. The stored records above stay lenient so older rows keep loading.
// Everything is bounded: a settings item over DynamoDB's 400 KB limit would be a 500.
const text = (max: number) => z.string().trim().min(1).max(max);
const Color = z.string().max(32);
const MAX_CONDITION_VALUE = 2000;
const InputCondition = FilterCondition.extend({
  field: z.string().max(100),
  value: z.unknown().refine((v) => JSON.stringify(v ?? null).length <= MAX_CONDITION_VALUE, 'Condition value is too long').optional(),
});
export const CreateLabelInput = Label.omit(stripped).extend({ name: text(40), color: Color }).partial({ color: true, entityTypes: true });
export const CreateChannelInput = Channel.omit(stripped).extend({ name: text(60), color: Color }).partial({ color: true, order: true, isActive: true });
export const CreateFieldOptionInput = FieldOption.omit(stripped).extend({ label: text(80), color: Color }).partial({ color: true, order: true, isActive: true });
export const CreateSavedFilterInput = SavedFilter.omit({ ...stripped, ownerId: true })
  .extend({ name: text(80), conditions: z.array(InputCondition).max(20) }).partial({ isShared: true, match: true });
const key = z.string().max(100);
export const PutViewPreferenceInput = ViewPreference.omit({ userId: true, viewKey: true }).extend({
  columns: z.array(z.object({ key, visible: z.boolean(), width: z.number().optional() })).max(100),
  sortBy: key.nullable(),
  dealCardFields: z.array(key).max(50),
}).partial();
export type Label = z.infer<typeof Label>;
export type Channel = z.infer<typeof Channel>;
export type FieldOption = z.infer<typeof FieldOption>;
export type SavedFilter = z.infer<typeof SavedFilter>;
export type ViewPreference = z.infer<typeof ViewPreference>;
