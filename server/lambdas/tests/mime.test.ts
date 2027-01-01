import { describe, expect, it } from 'vitest';
import { buildRfc822, htmlToPlain } from '../src/shared/integrations/mime';

const mail = { from: 'ali@example.com', to: ['sara@example.com'], cc: [], bcc: [], subject: 'Hello', bodyHtml: 'Hi Sara,<br><br>Tom &amp; I can meet on Monday.' };
const parts = (raw: string) => raw.split(/--=_salesync_[\w-]+(?:--)?\r\n/).slice(1).filter(Boolean)
  .map((p) => { const [head, ...body] = p.split('\r\n\r\n'); return { head: head!, text: Buffer.from(body.join(''), 'base64').toString('utf8') }; });

describe('outgoing mail', () => {
  it('carries a plain text and an HTML version', () => {
    const [plain, html] = parts(buildRfc822(mail));
    expect(plain!.head).toContain('text/plain');
    expect(plain!.text).toBe('Hi Sara,\n\nTom & I can meet on Monday.');
    expect(html!.head).toContain('text/html');
    expect(html!.text).toContain(mail.bodyHtml);
  });

  it('names the sender, and cannot be given extra headers through the name', () => {
    expect(buildRfc822({ ...mail, fromName: 'Ali Khan' })).toMatch(/^From: "Ali Khan" <ali@example\.com>\r\n/);
    expect(buildRfc822({ ...mail, fromName: 'علی' })).toMatch(/^From: =\?UTF-8\?B\?[\w+/=]+\?= <ali@example\.com>\r\n/);
    expect(buildRfc822({ ...mail, fromName: 'A"\r\nBcc: x@example.com' })).toMatch(/^From: "A\\" Bcc: x@example\.com" <ali@example\.com>\r\nTo:/);
    expect(buildRfc822(mail)).toMatch(/^From: ali@example\.com\r\n/);
  });

  it('keeps every line within the length mail servers accept', () => {
    expect(Math.max(...buildRfc822({ ...mail, bodyHtml: 'x'.repeat(5000) }).split('\r\n').map((l) => l.length))).toBeLessThanOrEqual(100);
  });

  it('keeps link addresses in the plain text', () => {
    expect(htmlToPlain('<p>See <a href="https://example.com/a">the plan</a></p>')).toBe('See the plan (https://example.com/a)');
  });
});
