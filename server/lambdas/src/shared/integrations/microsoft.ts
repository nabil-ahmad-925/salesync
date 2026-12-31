import { accessTokenFor } from './oauth';
import { api } from './http';
import { stripHtml } from './mime';
import type { Addr, CalendarChanges, CalendarEventInput, CalendarProvider, MailChanges, MailProvider, OutgoingMail, RemoteMessage, SyncChoice } from './types';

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

  async listFolders() {
    const t = await this.token();
    const out: { id: string; name: string }[] = [];
    let url: string | undefined = `${G}/me/mailFolders?$top=100&$select=id,displayName`;
    while (url) {
      const r: { value: { id: string; displayName: string }[]; '@odata.nextLink'?: string } | null = await api(t, url);
      out.push(...(r?.value ?? []).filter((f) => !['Drafts', 'Junk Email', 'Deleted Items', 'Outbox'].includes(f.displayName)).map((f) => ({ id: f.id, name: f.displayName })));
      url = r?.['@odata.nextLink'];
    }
    return out;
  }

  async listChanges(cursor: string | null, choice?: SyncChoice): Promise<MailChanges> {
    const t = await this.token();
    const links: Record<string, string> = cursor ? (JSON.parse(cursor) as Record<string, string>) : {};
    const messages: RemoteMessage[] = [];
    let folders: [string, 'inbound' | 'outbound'][] = [['inbox', 'inbound'], ['sentitems', 'outbound']];
    if (choice) {
      const sent = (await api<{ id: string }>(t, `${G}/me/mailFolders/sentitems?$select=id`))?.id;
      folders = (choice.folders ?? (await this.listFolders()).map((f) => f.id)).map((id) => [id, id === sent ? 'outbound' : 'inbound']);
    }
    const since = choice?.since ? `&$filter=${encodeURIComponent(`receivedDateTime ge ${choice.since}`)}` : '';
    for (const [folder, direction] of folders) {
      let url: string | undefined = links[folder] ?? `${G}/me/mailFolders/${folder}/messages/delta?$top=50&$select=id,conversationId,subject,bodyPreview,sentDateTime,receivedDateTime,isRead,isDraft,body,from,toRecipients,ccRecipients,bccRecipients${since}`;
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

const WINDOWS_TO_IANA: Record<string, string> = {
  'UTC': 'UTC',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Mountain Standard Time': 'America/Denver',
  'Central Standard Time': 'America/Chicago',
  'Eastern Standard Time': 'America/New_York',
  'Atlantic Standard Time': 'America/Halifax',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Romance Standard Time': 'Europe/Paris',
  'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'Russian Standard Time': 'Europe/Moscow',
  'Pakistan Standard Time': 'Asia/Karachi',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
};
const ianaZone = (timeZone: string): string => WINDOWS_TO_IANA[timeZone] ?? timeZone;

function localToUtcIso(dateTime: string, timeZone: string): string | null {
  const tz = ianaZone(timeZone);
  const target = dateTime.endsWith('Z') ? dateTime.slice(0, -1) : dateTime;
  const targetAsUtcMs = Date.parse(`${target}Z`);
  let candidate = targetAsUtcMs;
  try {
    for (let i = 0; i < 3; i++) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date(candidate));
      const get = (t: string) => parts.find((p) => p.type === t)!.value;
      const formattedAsUtcMs = Date.parse(`${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}Z`);
      const next = candidate + (targetAsUtcMs - formattedAsUtcMs);
      if (next === candidate) break;
      candidate = next;
    }
  } catch { return null; }
  return new Date(candidate).toISOString();
}
const utc = (d?: { dateTime: string; timeZone?: string }) => {
  if (!d) return new Date().toISOString();
  const withZ = d.dateTime.endsWith('Z') ? d.dateTime : `${d.dateTime}Z`;
  if (!d.timeZone || d.timeZone === 'UTC' || d.dateTime.endsWith('Z')) return withZ;
  return localToUtcIso(d.dateTime, d.timeZone) ?? withZ;
};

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
  async listBusy(_calendarId: string, startIso: string, endIso: string): Promise<{ startIso: string; endIso: string }[]> {
    const t = await this.token();
    const start = startIso.replace(/Z$/, '');
    const end = endIso.replace(/Z$/, '');
    const busy: { startIso: string; endIso: string }[] = [];
    let url: string | undefined = `${G}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}&$select=start,end,showAs&$top=100`;
    while (url) {
      const res: { value?: (MEvent & { showAs?: string })[]; '@odata.nextLink'?: string } | null = await api(t, url);
      for (const e of res?.value ?? []) if (!e['@removed'] && e.showAs !== 'free') busy.push({ startIso: utc(e.start), endIso: utc(e.end) });
      url = res?.['@odata.nextLink'];
    }
    return busy;
  }
  async createEvent(_c: string, input: CalendarEventInput) {
    const e = await api<MEvent>(await this.token(), `${G}/me/events`, { method: 'POST', body: mEvent(input) });
    return { externalId: e!.id, videoLink: e!.onlineMeeting?.joinUrl ?? null };
  }
  async updateEvent(_c: string, id: string, input: CalendarEventInput) { await api(await this.token(), `${G}/me/events/${id}`, { method: 'PATCH', body: mEvent(input) }); }
  async deleteEvent(_c: string, id: string) { await api(await this.token(), `${G}/me/events/${id}`, { method: 'DELETE', allow: [404] }); }

  private static readonly MARKER_PROP_ID = 'String {66f5a359-4659-4830-9070-00047ec6ac6e} Name salesyncOperationId';
  async createEventIdempotent(_c: string, input: CalendarEventInput, operationId: string) {
    const token = await this.token();
    const filter = encodeURIComponent(`singleValueExtendedProperties/Any(ep: ep/id eq '${GraphCalendarProvider.MARKER_PROP_ID}' and ep/value eq '${operationId}')`);
    const found = await api<{ value: MEvent[] }>(token, `${G}/me/events?$filter=${filter}&$select=id,onlineMeeting`);
    if (found?.value?.[0]) return { externalId: found.value[0].id, videoLink: found.value[0].onlineMeeting?.joinUrl ?? null, recoverable: false };
    const body = { ...mEvent(input), singleValueExtendedProperties: [{ id: GraphCalendarProvider.MARKER_PROP_ID, value: operationId }] };
    const e = await api<MEvent>(token, `${G}/me/events`, { method: 'POST', body });
    return { externalId: e!.id, videoLink: e!.onlineMeeting?.joinUrl ?? null, recoverable: false };
  }
}
