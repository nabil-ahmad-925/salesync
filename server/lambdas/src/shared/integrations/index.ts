import { decryptSecret } from '../services';
import { HttpError } from '../http/errors';
import type { CalendarAccount, EmailAccount } from '../types/accounts';
import { GmailProvider, GoogleCalendarProvider } from './google';
import { GraphCalendarProvider, GraphMailProvider } from './microsoft';
import type { CalendarProvider, MailProvider, StoredCredentials } from './types';

export async function credentialsOf(account: { credentialsEnc: string }): Promise<StoredCredentials> {
  return JSON.parse(await decryptSecret(account.credentialsEnc)) as StoredCredentials;
}

                                                                           
export async function mailProviderFor(account: EmailAccount): Promise<MailProvider> {
  const creds = await credentialsOf(account);
  if (account.provider === 'google' && creds.refreshToken) return new GmailProvider(creds.refreshToken);
  if (account.provider === 'microsoft' && creds.refreshToken) return new GraphMailProvider(creds.refreshToken);
  throw new HttpError('not_implemented', `The ${account.provider} mail adapter is not available yet. Google and Microsoft are supported first`);
}
export async function calendarProviderFor(account: CalendarAccount): Promise<CalendarProvider> {
  const creds = await credentialsOf(account);
  if (account.provider === 'google' && creds.refreshToken) return new GoogleCalendarProvider(creds.refreshToken);
  if (account.provider === 'microsoft' && creds.refreshToken) return new GraphCalendarProvider(creds.refreshToken);
  throw new HttpError('not_implemented', `The ${account.provider} calendar adapter is not available yet. Google and Microsoft are supported first`);
}
