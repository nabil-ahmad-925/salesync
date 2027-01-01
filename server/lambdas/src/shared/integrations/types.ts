export interface Addr { name?: string; email: string }

export interface RemoteMessage {
  providerMessageId: string;
  providerThreadId: string;
  direction: 'inbound' | 'outbound';
  from: Addr; to: Addr[]; cc: Addr[]; bcc: Addr[];
  subject: string; snippet: string; sentAt: string;
  bodyHtml: string; isUnread: boolean;
}
export interface MailChanges { messages: RemoteMessage[]; nextCursor: string }
export interface OutgoingMail { from: string; to: string[]; cc: string[]; bcc: string[]; subject: string; bodyHtml: string }

                                                                                                    
export interface MailFolder { id: string; name: string }
/** What the owner chose to sync. Without it, a mailbox syncs its inbox and sent mail as before. */
export interface SyncChoice { since: string | null; folders: string[] | null }
export interface MailProvider {
  listFolders(): Promise<MailFolder[]>;
  listChanges(cursor: string | null, choice?: SyncChoice): Promise<MailChanges>;
  send(mail: OutgoingMail): Promise<{ providerMessageId: string | null; providerThreadId: string | null }>;
}

export interface CalendarEventInput {
  subject: string; startIso: string; endIso: string; timezone: string; attendees: string[]; location?: string | null; description?: string | null;
  /** False for an event that needs no video meeting, such as a task. */
  conference?: boolean;
}
export interface RemoteEvent { externalId: string; subject: string; startIso: string; endIso: string; location: string | null; videoLink: string | null }
export interface CalendarChanges { events: RemoteEvent[]; deletedIds: string[]; nextSyncToken: string | null }

export interface CalendarProvider {
  listChanges(calendarId: string, syncToken: string | null): Promise<CalendarChanges>;
  listBusy(calendarId: string, startIso: string, endIso: string): Promise<{ startIso: string; endIso: string }[]>;
  createEvent(calendarId: string, input: CalendarEventInput): Promise<{ externalId: string; videoLink: string | null }>;
  updateEvent(calendarId: string, externalId: string, input: CalendarEventInput): Promise<void>;
  deleteEvent(calendarId: string, externalId: string): Promise<void>;
  createEventIdempotent(calendarId: string, input: CalendarEventInput, operationId: string): Promise<{ externalId: string; videoLink: string | null; recoverable: boolean }>;
}

                                                        
export interface StoredCredentials {
  provider: 'google' | 'microsoft' | 'imap' | 'caldav';
  refreshToken?: string;
  imap?: { imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; username: string; password: string };
}
export interface AccessToken { token: string; expiresAt: number }
