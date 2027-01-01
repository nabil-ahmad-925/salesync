import { z } from 'zod';
import { Id, IsoTimestamp, Audit } from './primitives';

export const MailProviderName = z.enum(['google', 'microsoft', 'imap']);
export const CalendarProviderName = z.enum(['google', 'microsoft', 'caldav']);
const status = z.enum(['connected', 'error', 'disconnected']);

export const EmailAccount = z.object({
  id: Id, ownerId: Id, provider: MailProviderName, address: z.string().email(), isShared: z.boolean(),
  scopes: z.array(z.string()), credentialsEnc: z.string(), status, statusMessage: z.string().nullable(),
  syncCursor: z.string().nullable(), lastSyncAt: IsoTimestamp.nullable(),
  // Choices made when connecting. The defaults keep mailboxes connected before these existed working as they did.
  visibility: z.enum(['shared', 'private']).default('shared'),
  setupPending: z.boolean().default(false),
  syncSince: IsoTimestamp.nullable().default(null),
  syncFolders: z.array(z.string()).nullable().default(null),
}).merge(Audit);
export const CalendarAccount = z.object({
  id: Id, ownerId: Id, provider: CalendarProviderName, address: z.string(), isShared: z.boolean(),
  credentialsEnc: z.string(), status, statusMessage: z.string().nullable(), calendarId: z.string().nullable(),
  syncToken: z.string().nullable(), lastSyncAt: IsoTimestamp.nullable(),
  // The owner's time zone at the last sync. When it changes, upcoming events are sent again in the new one.
  ownerTimezone: z.string().nullable().default(null),
}).merge(Audit);
                                                   
export const PublicEmailAccount = EmailAccount.omit({ credentialsEnc: true });
export const PublicCalendarAccount = CalendarAccount.omit({ credentialsEnc: true });

export const ConnectUrlInput = z.object({ redirectUri: z.string().url(), kinds: z.array(z.enum(['mail', 'calendar'])).min(1).default(['mail', 'calendar']), loginHint: z.string().email().max(254).optional() });
export const OAuthCallbackInput = z.object({
  code: z.string().min(1), state: z.string().min(1), redirectUri: z.string().url(),
  isShared: z.boolean().default(false),
});
export const StartSyncInput = z.object({
  visibility: z.enum(['shared', 'private']),
  pastDays: z.number().int().min(0).max(365),
  // null means every folder except spam, trash and drafts.
  folders: z.array(z.string().min(1).max(300)).min(1).max(100).nullable(),
});
export const ImapConnectInput = z.object({
  address: z.string().email(), imapHost: z.string(), imapPort: z.number().int().default(993),
  smtpHost: z.string(), smtpPort: z.number().int().default(587), username: z.string(), password: z.string(),
  isShared: z.boolean().default(false),
});
export type EmailAccount = z.infer<typeof EmailAccount>;
export type CalendarAccount = z.infer<typeof CalendarAccount>;
