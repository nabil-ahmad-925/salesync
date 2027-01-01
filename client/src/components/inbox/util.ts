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

export function shortWhen(iso: string) {
  const d = new Date(iso); const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const toHtml = (text: string) => (/<\/?[a-z][^>]*>/i.test(text) ? text : text.split('\n').map((l) => `<p>${l ? escapeHtml(l) : '<br>'}</p>`).join(''));
export function toText(html: string) {
  if (!html || /<(?!\/?(p|br)\b)[a-z/!]/i.test(html)) return html;
  return html.replace(/<p><br\s*\/?><\/p>/gi, '<p></p>').replace(/<\/p>\s*<p[^>]*>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?p[^>]*>/gi, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
export const plainText = (html: string) => (new DOMParser().parseFromString(html.replace(/<(br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi, '$&\n'), 'text/html').body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
