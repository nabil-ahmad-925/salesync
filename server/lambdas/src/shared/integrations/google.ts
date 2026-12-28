import { accessTokenFor } from './oauth';
import { api } from './http';
import { buildRfc822, parseAddressList, stripHtml } from './mime';
import type { CalendarChanges, CalendarEventInput, CalendarProvider, MailChanges, MailProvider, RemoteMessage } from './types';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CAL = 'https://www.googleapis.com/calendar/v3/calendars';

interface GPart { mimeType?: string; body?: { data?: string }; parts?: GPart[] }
interface GMessage { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: GPart & { headers?: { name: string; value: string }[] } }

const b64 = (d?: string) => (d ? Buffer.from(d, 'base64url').toString('utf8') : '');
function bodyOf(p: GPart | undefined): string {
  if (!p) return '';
  const find = (part: GPart, type: string): string => {
    if (part.mimeType === type && part.body?.data) return b64(part.body.data);
    for (const c of part.parts ?? []) { const r = find(c, type); if (r) return r; }
    return '';
  };
  return find(p, 'text/html') || `<pre>${find(p, 'text/plain')}</pre>`;
}
export function parseGmail(m: GMessage): RemoteMessage {
  const h = (n: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === n)?.value;
  const html = bodyOf(m.payload);
  return {
    providerMessageId: m.id, providerThreadId: m.threadId, direction: m.labelIds?.includes('SENT') ? 'outbound' : 'inbound',
    from: parseAddressList(h('from'))[0] ?? { email: '' }, to: parseAddressList(h('to')), cc: parseAddressList(h('cc')), bcc: parseAddressList(h('bcc')),
    subject: h('subject') ?? '(no subject)', snippet: m.snippet ?? stripHtml(html).slice(0, 200),
    sentAt: new Date(Number(m.internalDate ?? Date.now())).toISOString(), bodyHtml: html, isUnread: !!m.labelIds?.includes('UNREAD'),
  };
}

export class GmailProvider implements MailProvider {
  constructor(private readonly refreshToken: string) {}
  private token() { return accessTokenFor('google', this.refreshToken); }

  async listChanges(cursor: string | null): Promise<MailChanges> {
    const t = await this.token();
    const profile = await api<{ historyId: string }>(t, `${GMAIL}/profile`);
    const ids = new Set<string>();
    if (cursor) {
      let page: string | undefined;
      do {
        const h = await api<{ history?: { messagesAdded?: { message: { id: string } }[] }[]; nextPageToken?: string }>(
          t, `${GMAIL}/history?startHistoryId=${cursor}&historyTypes=messageAdded&maxResults=100${page ? `&pageToken=${page}` : ''}`, { allow: [404] });
        if (!h) { cursor = null; break; }                                              
        for (const e of h.history ?? []) for (const a of e.messagesAdded ?? []) ids.add(a.message.id);
        page = h.nextPageToken;
      } while (page);
    }
    if (!cursor) {
      for (const label of ['INBOX', 'SENT']) {
        const l = await api<{ messages?: { id: string }[] }>(t, `${GMAIL}/messages?labelIds=${label}&maxResults=50`);
        for (const m of l?.messages ?? []) ids.add(m.id);
      }
    }
    const messages: RemoteMessage[] = [];
    for (const id of ids) {
      const m = await api<GMessage>(t, `${GMAIL}/messages/${id}?format=full`, { allow: [404] });
      if (m && !m.labelIds?.includes('DRAFT')) messages.push(parseGmail(m));
    }
    return { messages, nextCursor: profile?.historyId ?? cursor ?? '' };
  }

  async send(mail: Parameters<MailProvider['send']>[0]) {
    const t = await this.token();
    const res = await api<{ id: string; threadId: string }>(t, `${GMAIL}/messages/send`, { method: 'POST', body: { raw: Buffer.from(buildRfc822(mail)).toString('base64url') } });
    return { providerMessageId: res?.id ?? null, providerThreadId: res?.threadId ?? null };
  }
}

const gEvent = (i: CalendarEventInput, withMeet: boolean) => ({
  summary: i.subject, location: i.location ?? undefined, description: i.description ?? undefined,
  start: { dateTime: i.startIso, timeZone: i.timezone }, end: { dateTime: i.endIso, timeZone: i.timezone },
  attendees: i.attendees.map((email) => ({ email })),
  ...(withMeet ? { conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
});
interface GEvent {
  id: string; status?: string; summary?: string; location?: string; hangoutLink?: string;
  start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
}
const videoLinkOf = (e: GEvent): string | null =>
  e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? e.hangoutLink ?? null;

export class GoogleCalendarProvider implements CalendarProvider {
  constructor(private readonly refreshToken: string) {}
  private token() { return accessTokenFor('google', this.refreshToken); }
  private url(calendarId: string, extra = '') { return `${CAL}/${encodeURIComponent(calendarId)}/events${extra}`; }

  async listChanges(calendarId: string, syncToken: string | null): Promise<CalendarChanges> {
    const t = await this.token();
    const events: CalendarChanges['events'] = []; const deletedIds: string[] = [];
    let page: string | undefined; let next: string | null = null; let token = syncToken;
    for (;;) {
      const q = new URLSearchParams({ maxResults: '250', singleEvents: 'true', ...(token ? { syncToken: token } : { timeMin: new Date(Date.now() - 30 * 86_400_000).toISOString() }), ...(page ? { pageToken: page } : {}) });
      const res = await api<{ items?: GEvent[]; nextPageToken?: string; nextSyncToken?: string }>(t, `${this.url(calendarId)}?${q}`, { allow: [410] });
      if (!res) { token = null; page = undefined; continue; }                      
      for (const e of res.items ?? []) {
        if (e.status === 'cancelled') { deletedIds.push(e.id); continue; }
        events.push({ externalId: e.id, subject: e.summary ?? '(no title)', startIso: e.start?.dateTime ?? `${e.start?.date}T00:00:00Z`, endIso: e.end?.dateTime ?? `${e.end?.date}T00:00:00Z`, location: e.location ?? null, videoLink: e.hangoutLink ?? null });
      }
      page = res.nextPageToken; next = res.nextSyncToken ?? next;
      if (!page) break;
    }
    return { events, deletedIds, nextSyncToken: next };
  }
  async listBusy(calendarId: string, startIso: string, endIso: string): Promise<{ startIso: string; endIso: string }[]> {
    const t = await this.token();
    const res = await api<{ calendars?: Record<string, { busy?: { start: string; end: string }[] }> }>(
      t, 'https://www.googleapis.com/calendar/v3/freeBusy',
      { method: 'POST', body: { timeMin: startIso, timeMax: endIso, items: [{ id: calendarId }] } },
    );
    return (res?.calendars?.[calendarId]?.busy ?? []).map((b) => ({ startIso: b.start, endIso: b.end }));
  }
  async createEvent(calendarId: string, input: CalendarEventInput) {
    const e = await api<GEvent>(await this.token(), this.url(calendarId, '?sendUpdates=all&conferenceDataVersion=1'), { method: 'POST', body: gEvent(input, true) });
    return { externalId: e!.id, videoLink: videoLinkOf(e!) };
  }
  // Google Calendar accepts a client-supplied event id on insert (base32hex: digits 0-9 and letters a-v,
  // 5-1024 chars) and rejects a second insert with the same id (409), so reusing our operationId as the
  // event id makes create genuinely idempotent: a retry after a crash either creates the event once, or
  // gets the 409 and recovers the same event by GETing that id.
  async createEventIdempotent(calendarId: string, input: CalendarEventInput, operationId: string) {
    const id = operationId.toLowerCase().replace(/[^a-v0-9]/g, '').slice(0, 1024) || 'a';
    const token = await this.token();
    const created = await api<GEvent>(token, this.url(calendarId, '?sendUpdates=all&conferenceDataVersion=1'), { method: 'POST', body: { ...gEvent(input, true), id }, allow: [409] });
    if (created) return { externalId: created.id, videoLink: videoLinkOf(created), recoverable: true };
    const existing = await api<GEvent>(token, this.url(calendarId, `/${id}`));
    return { externalId: existing!.id, videoLink: videoLinkOf(existing!), recoverable: true };
  }
  async updateEvent(calendarId: string, id: string, input: CalendarEventInput) {
    await api(await this.token(), this.url(calendarId, `/${id}?sendUpdates=all`), { method: 'PATCH', body: gEvent(input, false) });
  }
  async deleteEvent(calendarId: string, id: string) {
    await api(await this.token(), this.url(calendarId, `/${id}?sendUpdates=all`), { method: 'DELETE', allow: [404, 410] });
  }
}
