import { z } from 'zod';

// Cognito sub: the full 36-character ID Cognito gives each user. It is stored exactly as Cognito returns it.
export const CognitoSub = z.guid();
// Records we create use 26-character ULIDs; fields that point to a user (createdBy, ownerId, ...) hold the Cognito sub.
export const Id = z.union([z.string().length(26), CognitoSub]);        
export const IsoTimestamp = z.string().datetime();
// IsoDate and Money describe STORED records and stay lenient: rows saved before a rule was tightened must still read back,
// because one unreadable row fails a whole list. Rules for what a client SENDS are InputIsoDate and InputMoney.
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const Money = z.object({ amount: z.number().finite(), currency: z.string().length(3) });
// Shape AND a real calendar day: rejects 2024-02-30 and month 13.
export const isRealCalendarDate = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
};
export const InputIsoDate = IsoDate.refine(isRealCalendarDate, 'Not a valid calendar date');
// Bounded so absurd values (e.g. 1e308) are a 400 instead of overflowing DynamoDB's number range; currency is normalised to upper case.
export const MAX_MONEY_AMOUNT = 1e15;
export const InputMoney = z.object({
  amount: z.number().finite().min(-MAX_MONEY_AMOUNT).max(MAX_MONEY_AMOUNT),
  currency: z.string().regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter code').transform((c) => c.toUpperCase()),
});
// Links are rendered as clickable hrefs, so script-like schemes are refused. A bare "example.com" stays allowed.
export const isSafeLink = (s: string): boolean => !/^(javascript|data|vbscript|file):/i.test(s.replace(/[\u0000-\u0020]/g, ''));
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
