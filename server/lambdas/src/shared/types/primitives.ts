import { z } from 'zod';

// Cognito sub: the full 36-character ID Cognito gives each user. It is stored exactly as Cognito returns it.
export const CognitoSub = z.guid();
// Records we create use 26-character ULIDs; fields that point to a user (createdBy, ownerId, ...) hold the Cognito sub.
export const Id = z.union([z.string().length(26), CognitoSub]);        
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
