interface Issue { code?: string; path?: (string | number)[]; message?: string; format?: string; validation?: string; origin?: string; type?: string; minimum?: number; maximum?: number; input?: unknown }

const LABELS: Record<string, string> = {
  linkedinUrl: 'LinkedIn', website: 'Website', avatarUrl: 'Photo link', videoLink: 'Video call link', liveUrl: 'Live link', repoUrl: 'Repository link', url: 'Link', links: 'Link', looms: 'Loom link',
  emails: 'Email', email: 'Email', adminEmail: 'Admin email', adminName: 'Admin name', phones: 'Phone', address: 'Address', attendeeEmails: 'Guest email', to: 'To', cc: 'Cc', bcc: 'Bcc', bodyHtml: 'Message',
  ownerId: 'Owner', organizationId: 'Organization', contactId: 'Contact', stageId: 'Stage', pipelineId: 'Pipeline', sourceChannelId: 'Source channel', defaultChannelId: 'Default source channel', statusId: 'Status', industryId: 'Industry', labelIds: 'Labels', roleId: 'Role', permissions: 'Permissions',
  numberOfEmployees: 'Employees', annualRevenue: 'Annual revenue', expectedCloseDate: 'Expected close', rottenAfterDays: 'Rotten after (days)', durationMinutes: 'Duration', durationOptions: 'Duration', dueTime: 'Time', imapHost: 'IMAP server', imapPort: 'IMAP port', smtpHost: 'SMTP server', smtpPort: 'SMTP port',
};
const words = (key: string) => { const w = key.replace(/(Id|Ids|Url)$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(); return w.charAt(0).toUpperCase() + w.slice(1); };

export const fieldLabel = (key: string): string => LABELS[key] ?? words(key);

function fieldName(path: (string | number)[]): string {
  const keys = path.filter((p): p is string => typeof p === 'string'); if (!keys.length) return '';
  const known = [...keys].reverse().find((k) => LABELS[k]); const key = known ?? keys[0]!;
  const after = path[path.indexOf(key) + 1];
  return (LABELS[key] ?? words(key)) + (typeof after === 'number' && after > 0 ? ` ${after + 1}` : '');
}

function advice(i: Issue): string {
  const kind = i.format ?? i.validation; const of = i.origin ?? i.type; const size = (n: number | undefined, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (kind === 'url') return 'enter a full web address, such as https://example.com.';
  if (kind === 'email') return 'enter a full email address, such as name@example.com.';
  if (kind === 'date' || kind === 'datetime' || kind === 'time') return `enter a valid ${kind === 'time' ? 'time' : 'date'}.`;
  if ((i.code === 'too_small' && i.minimum === undefined) || (i.code === 'too_big' && i.maximum === undefined)) return i.code === 'too_small' ? 'this is too short or too low.' : 'this is too long or too high.';
  if (i.code === 'too_small') return of === 'string' ? (i.minimum === 1 ? 'this cannot be empty.' : `use at least ${size(i.minimum, 'character')}.`) : of === 'array' ? (i.minimum === 1 ? 'choose at least one.' : `choose at least ${i.minimum}.`) : `enter a number that is not below ${i.minimum}.`;
  if (i.code === 'too_big') return of === 'string' ? `use at most ${size(i.maximum, 'character')}.` : of === 'array' ? `choose at most ${i.maximum}.` : `enter a number that is not above ${i.maximum}.`;
  if (i.code === 'invalid_type') return /received (undefined|null)/i.test(i.message ?? '') ? 'this is required.' : /expected (number|int)/i.test(i.message ?? '') ? 'enter a whole number.' : 'this is not valid.';
  if (i.code === 'invalid_value' || i.code === 'invalid_enum_value') return 'choose one of the listed options.';
  if (/http\(s\) URL/i.test(i.message ?? '')) return 'enter a full web address, such as https://example.com.';
  if (i.code === 'custom' && i.message && !/^Invalid/.test(i.message)) return i.message;
  return 'this is not valid.';
}

export function explainIssues(issues: unknown): string | null {
  if (!Array.isArray(issues) || !issues.length) return null;
  const lines = (issues as Issue[]).map((i) => { const name = fieldName(i.path ?? []); const text = advice(i); return name ? `${name}: ${text}` : text.charAt(0).toUpperCase() + text.slice(1); });
  return [...new Set(lines)].slice(0, 6).join('\n');
}

/** An import reports a rejected row as the raw list of issues, cut at 200 characters. */
export function explainRow(message: string): string {
  if (!/^\s*\[/.test(message)) return message;
  try { return explainIssues(JSON.parse(message)) ?? message; } catch {
    const pick = (k: string) => new RegExp(`"${k}":\\s*"([^"]+)"`).exec(message)?.[1];
    const path = [.../"path":\s*\[([^\]]*)/.exec(message)?.[1]?.matchAll(/"([^"]+)"/g) ?? []].map((m) => m[1]!);
    return explainIssues([{ code: pick('code'), format: pick('format'), path }]) ?? 'This row has a value that is not valid.';
  }
}

export const explainStatus = (status: number): string => (
  status === 403 ? 'You do not have permission to do this.' : status === 404 ? 'This could not be found. It may have been deleted.' : status === 413 ? 'This is too large to send.'
    : status === 429 ? 'Too many requests at once. Wait a moment and try again.' : status === 502 || status === 503 || status === 504 ? 'Salesync took too long to answer. Please try again in a moment.'
      : 'Something went wrong on our side. Please try again.');

/** "www.linkedin.com/x" is how people type it, but only full addresses are accepted. Pasting after a ready-typed "https://" doubles it. */
export const webAddress = (value: string): string | null => { const v = value.trim().replace(/^(?:https?:\/\/)+(?=https?:\/\/)/i, ''); return !v ? null : /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`; };
