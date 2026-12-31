import type { EmailThread } from '@shared/types/email';
import type { RecordLinks } from '@shared/types/primitives';

export type Addr = EmailThread['participants'][number];
export const LINK_KINDS = [
  { key: 'contactIds', kind: 'contacts', label: 'Person', icon: 'contact' },
  { key: 'organizationIds', kind: 'organizations', label: 'Organization', icon: 'org' },
  { key: 'dealIds', kind: 'deals', label: 'Deal', icon: 'deals' },
  { key: 'leadIds', kind: 'leads', label: 'Lead', icon: 'leads' },
] as const;
export const linkCount = (l?: RecordLinks) => (l ? LINK_KINDS.reduce((n, k) => n + l[k.key].length, 0) : 0);
export const who = (a: Addr) => a.name || a.email;

/** Time today, day and month this year, full date before that. */
export function shortWhen(iso: string) {
  const d = new Date(iso); const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** What is typed becomes paragraphs; something already written as HTML is left as it is. */
export const toHtml = (text: string) => (/<\/?[a-z][^>]*>/i.test(text) ? text : text.split('\n').map((l) => `<p>${l ? escapeHtml(l) : '<br>'}</p>`).join(''));
/** The reverse, for drafts made only of simple paragraphs; richer HTML stays as HTML so nothing is lost. */
export function toText(html: string) {
  if (!html || /<(?!\/?(p|br)\b)[a-z/!]/i.test(html)) return html;
  return html.replace(/<p><br\s*\/?><\/p>/gi, '<p></p>').replace(/<\/p>\s*<p[^>]*>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?p[^>]*>/gi, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
/** Readable words of a received message, for quoting in a forward. */
export const plainText = (html: string) => (new DOMParser().parseFromString(html.replace(/<(br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi, '$&\n'), 'text/html').body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
