import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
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
export const CreateLabelInput = Label.omit(stripped).partial({ color: true, entityTypes: true });
export const CreateChannelInput = Channel.omit(stripped).partial({ color: true, order: true, isActive: true });
export const CreateFieldOptionInput = FieldOption.omit(stripped).partial({ color: true, order: true, isActive: true });
export const CreateSavedFilterInput = SavedFilter.omit({ ...stripped, ownerId: true }).partial({ isShared: true, match: true });
export const PutViewPreferenceInput = ViewPreference.omit({ userId: true, viewKey: true }).partial();
export type Label = z.infer<typeof Label>;
export type Channel = z.infer<typeof Channel>;
export type FieldOption = z.infer<typeof FieldOption>;
export type SavedFilter = z.infer<typeof SavedFilter>;
export type ViewPreference = z.infer<typeof ViewPreference>;
export type StoredLabel = Label & DynamoPrimaryKey;
export type StoredChannel = Channel & DynamoPrimaryKey;
export type StoredFieldOption = FieldOption & DynamoPrimaryKey;
export type StoredSavedFilter = SavedFilter & DynamoPrimaryKey;
export type StoredViewPreference = ViewPreference & DynamoPrimaryKey;
