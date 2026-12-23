import { accessTokenFor } from './oauth';
import { api } from './http';
import { stripHtml } from './mime';
import type { Addr, CalendarChanges, CalendarEventInput, CalendarProvider, MailChanges, MailProvider, OutgoingMail, RemoteMessage } from './types';

const G = 'https://graph.microsoft.com/v1.0';
interface MRecipient { emailAddress?: { name?: string; address?: string } }
interface MMessage { id: string; conversationId?: string; subject?: string; bodyPreview?: string; sentDateTime?: string; receivedDateTime?: string; isRead?: boolean; isDraft?: boolean; body?: { content?: string }; from?: MRecipient; toRecipients?: MRecipient[]; ccRecipients?: MRecipient[]; bccRecipients?: MRecipient[]; '@removed'?: unknown }
const addr = (r?: MRecipient): Addr => ({ name: r?.emailAddress?.name || undefined, email: (r?.emailAddress?.address ?? '').toLowerCase() });

function parseMessage(m: MMessage, direction: 'inbound' | 'outbound'): RemoteMessage {
  const html = m.body?.content ?? '';
  return {
    providerMessageId: m.id, providerThreadId: m.conversationId ?? m.id, direction, from: addr(m.from),
    to: (m.toRecipients ?? []).map(addr), cc: (m.ccRecipients ?? []).map(addr), bcc: (m.bccRecipients ?? []).map(addr),
    subject: m.subject ?? '(no subject)', snippet: m.bodyPreview ?? stripHtml(html).slice(0, 200),
    sentAt: m.sentDateTime ?? m.receivedDateTime ?? new Date().toISOString(), bodyHtml: html, isUnread: m.isRead === false,
  };
}

                                                 
export class GraphMailProvider implements MailProvider {
  constructor(private readonly refreshToken: string) {}
  private token() { return accessTokenFor('microsoft', this.refreshToken); }

  async listChanges(cursor: string | null): Promise<MailChanges> {
    const t = await this.token();
    const links: Record<string, string> = cursor ? (JSON.parse(cursor) as Record<string, string>) : {};
    const messages: RemoteMessage[] = [];
    for (const [folder, direction] of [['inbox', 'inbound'], ['sentitems', 'outbound']] as const) {
      let url: string | undefined = links[folder] ?? `${G}/me/mailFolders/${folder}/messages/delta?$top=50&$select=id,conversationId,subject,bodyPreview,sentDateTime,receivedDateTime,isRead,isDraft,body,from,toRecipients,ccRecipients,bccRecipients`;
      let pages = 0;
      while (url && pages++ < 20) {
        const res: { value: MMessage[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string } | null = await api(t, url);
        for (const m of res?.value ?? []) if (!m['@removed'] && !m.isDraft) messages.push(parseMessage(m, direction));
        if (res?.['@odata.deltaLink']) links[folder] = res['@odata.deltaLink'];
        url = res?.['@odata.nextLink'];
      }
    }
    return { messages, nextCursor: JSON.stringify(links) };
  }
  async send(mail: OutgoingMail) {
    const rec = (xs: string[]) => xs.map((address) => ({ emailAddress: { address } }));
    await api(await this.token(), `${G}/me/sendMail`, { method: 'POST', body: { message: { subject: mail.subject, body: { contentType: 'HTML', content: mail.bodyHtml }, toRecipients: rec(mail.to), ccRecipients: rec(mail.cc), bccRecipients: rec(mail.bcc) }, saveToSentItems: true } });
    return { providerMessageId: null, providerThreadId: null };                                                               
  }
}

const mEvent = (i: CalendarEventInput) => ({
  subject: i.subject, location: i.location ? { displayName: i.location } : undefined, body: i.description ? { contentType: 'text', content: i.description } : undefined,
  start: { dateTime: i.startIso.replace(/Z$/, ''), timeZone: i.timezone }, end: { dateTime: i.endIso.replace(/Z$/, ''), timeZone: i.timezone },
  attendees: i.attendees.map((address) => ({ emailAddress: { address }, type: 'required' })),
});
interface MEvent { id: string; subject?: string; location?: { displayName?: string }; start?: { dateTime: string; timeZone?: string }; end?: { dateTime: string; timeZone?: string }; onlineMeeting?: { joinUrl?: string }; '@removed'?: unknown }
const utc = (d?: { dateTime: string }) => (d ? (d.dateTime.endsWith('Z') ? d.dateTime : `${d.dateTime}Z`) : new Date().toISOString());

export class GraphCalendarProvider implements CalendarProvider {
  constructor(private readonly refreshToken: string) {}
  private token() { return accessTokenFor('microsoft', this.refreshToken); }
  async listChanges(_calendarId: string, syncToken: string | null): Promise<CalendarChanges> {
    const t = await this.token();
    const events: CalendarChanges['events'] = []; const deletedIds: string[] = [];
    let url: string | undefined = syncToken ?? `${G}/me/events/delta?$top=50&$select=id,subject,location,start,end,onlineMeeting`;
    let delta: string | null = null; let pages = 0;
    while (url && pages++ < 20) {
      const res: { value: MEvent[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string } | null = await api(t, url, { allow: [410] });
      if (!res) { url = `${G}/me/events/delta?$top=50`; continue; }
      for (const e of res.value) {
        if (e['@removed']) deletedIds.push(e.id);
        else events.push({ externalId: e.id, subject: e.subject ?? '(no title)', startIso: utc(e.start), endIso: utc(e.end), location: e.location?.displayName || null, videoLink: e.onlineMeeting?.joinUrl ?? null });
      }
      delta = res['@odata.deltaLink'] ?? delta; url = res['@odata.nextLink'];
    }
    return { events, deletedIds, nextSyncToken: delta };
  }
  async createEvent(_c: string, input: CalendarEventInput) {
    const e = await api<MEvent>(await this.token(), `${G}/me/events`, { method: 'POST', body: mEvent(input) });
    return { externalId: e!.id, videoLink: e!.onlineMeeting?.joinUrl ?? null };
  }
  async updateEvent(_c: string, id: string, input: CalendarEventInput) { await api(await this.token(), `${G}/me/events/${id}`, { method: 'PATCH', body: mEvent(input) }); }
  async deleteEvent(_c: string, id: string) { await api(await this.token(), `${G}/me/events/${id}`, { method: 'DELETE', allow: [404] }); }
}
