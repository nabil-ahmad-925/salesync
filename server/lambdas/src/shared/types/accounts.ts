import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, IsoTimestamp, Audit } from './primitives';

export const MailProviderName = z.enum(['google', 'microsoft', 'imap']);
export const CalendarProviderName = z.enum(['google', 'microsoft', 'caldav']);
const status = z.enum(['connected', 'error', 'disconnected']);

export const EmailAccount = z.object({
  id: Id, ownerId: Id, provider: MailProviderName, address: z.string().email(), isShared: z.boolean(),
  scopes: z.array(z.string()), credentialsEnc: z.string(), status, statusMessage: z.string().nullable(),
  syncCursor: z.string().nullable(), lastSyncAt: IsoTimestamp.nullable(),
}).merge(Audit);
export const CalendarAccount = z.object({
  id: Id, ownerId: Id, provider: CalendarProviderName, address: z.string(), isShared: z.boolean(),
  credentialsEnc: z.string(), status, statusMessage: z.string().nullable(), calendarId: z.string().nullable(),
  syncToken: z.string().nullable(), lastSyncAt: IsoTimestamp.nullable(),
}).merge(Audit);
                                                   
export const PublicEmailAccount = EmailAccount.omit({ credentialsEnc: true });
export const PublicCalendarAccount = CalendarAccount.omit({ credentialsEnc: true });

export const ConnectUrlInput = z.object({ redirectUri: z.string().url(), kinds: z.array(z.enum(['mail', 'calendar'])).min(1).default(['mail', 'calendar']) });
export const OAuthCallbackInput = z.object({
  code: z.string().min(1), state: z.string().min(1), redirectUri: z.string().url(),
  isShared: z.boolean().default(false),
});
export const ImapConnectInput = z.object({
  address: z.string().email(), imapHost: z.string(), imapPort: z.number().int().default(993),
  smtpHost: z.string(), smtpPort: z.number().int().default(587), username: z.string(), password: z.string(),
  isShared: z.boolean().default(false),
});
export type EmailAccount = z.infer<typeof EmailAccount>;
export type CalendarAccount = z.infer<typeof CalendarAccount>;
export type StoredEmailAccount = EmailAccount & DynamoPrimaryKey;
export type StoredCalendarAccount = CalendarAccount & DynamoPrimaryKey;
