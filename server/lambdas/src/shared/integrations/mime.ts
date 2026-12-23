import type { OutgoingMail } from './types';

const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
                                                                               
export function buildRfc822(m: OutgoingMail): string {
  const lines = [
    `From: ${m.from}`, `To: ${m.to.join(', ')}`, ...(m.cc.length ? [`Cc: ${m.cc.join(', ')}`] : []), ...(m.bcc.length ? [`Bcc: ${m.bcc.join(', ')}`] : []),
    `Subject: ${encodeHeader(m.subject)}`, 'MIME-Version: 1.0', 'Content-Type: text/html; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(m.bodyHtml, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
  ];
  return lines.join('\r\n');
}
export const stripHtml = (html: string) => html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

                                         
export function parseAddressList(header: string | undefined): { name?: string; email: string }[] {
  if (!header) return [];
  return header.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = /^(?:"?([^"<]*)"?\s*)?<([^>]+)>$/.exec(p);
    return m ? { name: m[1]?.trim() || undefined, email: m[2]!.trim().toLowerCase() } : { email: p.toLowerCase() };
  });
}
