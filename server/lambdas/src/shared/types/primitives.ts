import { z } from 'zod';

/** Physical primary-key fields shared by persisted DynamoDB item types. */
export interface DynamoPrimaryKey {
  pk: string;
  sk: string;
}

export const Id = z.string().length(26);        
export const IsoTimestamp = z.string().datetime();
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const Money = z.object({ amount: z.number().finite(), currency: z.string().length(3) });
export const Address = z.object({
  formatted: z.string(),
  street: z.string().optional(),
  city: z.string().optional(),
  region: z.string().optional(),
  postalCode: z.string().optional(),
  country: z.string().optional(),
});
export const ContactPoint = z.object({
  value: z.string().min(1),
  label: z.enum(['work', 'home', 'mobile', 'other']),
  primary: z.boolean(),
});
export const RecordLinks = z.object({
  contactIds: z.array(Id),
  organizationIds: z.array(Id),
  leadIds: z.array(Id),
  dealIds: z.array(Id),
});
export const Audit = z.object({
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
  createdBy: Id,
  deletedAt: IsoTimestamp.nullable(),
});
export const count = z.number().int().nonnegative();
export const Html = z.string().max(100_000);                                             
export const SourceOrigin = z.enum(['manual', 'import', 'api', 'web_form', 'integration']);

export type Money = z.infer<typeof Money>;
export type Address = z.infer<typeof Address>;
export type ContactPoint = z.infer<typeof ContactPoint>;
export type RecordLinks = z.infer<typeof RecordLinks>;
export type Audit = z.infer<typeof Audit>;
export const emptyLinks = (): RecordLinks => ({ contactIds: [], organizationIds: [], leadIds: [], dealIds: [] });
