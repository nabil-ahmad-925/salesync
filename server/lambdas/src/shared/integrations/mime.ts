import { randomUUID } from 'node:crypto';
import type { OutgoingMail } from './types';

const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const base64Lines = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/(.{76})(?=.)/g, '$1\r\n');

function mailbox(address: string, name?: string): string {
  const clean = name?.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  if (!clean) return address;
  return /^[\x20-\x7e]*$/.test(clean) ? `"${clean.replace(/(["\\])/g, '\\$1')}" <${address}>` : `${encodeHeader(clean)} <${address}>`;
}

export const htmlToPlain = (html: string) => html
  .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/\r?\n/g, ' ')
  .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, url: string, text: string) => (text.replace(/<[^>]+>/g, '').trim() === url ? url : `${text} (${url})`))
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&')
  .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Both a plain text and an HTML version, and the sender's name: spam filters count against mail that lacks them. */
export function buildRfc822(m: OutgoingMail): string {
  const boundary = `=_salesync_${randomUUID()}`;
  const part = (type: string, body: string) => [`--${boundary}`, `Content-Type: ${type}; charset="UTF-8"`, 'Content-Transfer-Encoding: base64', '', base64Lines(body)];
  return [
    `From: ${mailbox(m.from, m.fromName)}`, `To: ${m.to.join(', ')}`, ...(m.cc.length ? [`Cc: ${m.cc.join(', ')}`] : []), ...(m.bcc.length ? [`Bcc: ${m.bcc.join(', ')}`] : []),
    `Subject: ${encodeHeader(m.subject)}`, 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    ...part('text/plain', htmlToPlain(m.bodyHtml)), ...part('text/html', `<!DOCTYPE html><html><body>${m.bodyHtml}</body></html>`), `--${boundary}--`, '',
  ].join('\r\n');
}
export const stripHtml = (html: string) => html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export function parseAddressList(header: string | undefined): { name?: string; email: string }[] {
  if (!header) return [];
  return header.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = /^(?:"?([^"<]*)"?\s*)?<([^>]+)>$/.exec(p);
    return m ? { name: m[1]?.trim() || undefined, email: m[2]!.trim().toLowerCase() } : { email: p.toLowerCase() };
  });
}
