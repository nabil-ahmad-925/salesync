                                                                                                  
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let field = ''; let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

const ALIASES: Record<string, string[]> = {
  firstName: ['first name', 'firstname', 'first_name', 'given name'],
  lastName: ['last name', 'lastname', 'last_name', 'surname', 'family name'],
  name: ['name', 'full name', 'contact name', 'contact name'],
  email: ['email', 'e-mail', 'email address', 'work email', 'contact email'],
  phone: ['phone', 'phone number', 'mobile', 'work phone', 'contact phone'],
  organization: ['organization', 'organisation', 'company', 'company name', 'organization name'],
  linkedin: ['linkedin', 'linkedin url', 'linkedin profile', 'linkedin profile url'],
  status: ['status'],
  channel: ['channel', 'source channel', 'source'],
  title: ['title', 'lead title', 'lead name', 'subject'],
  value: ['value', 'amount', 'deal value', 'lead value'],
  currency: ['currency'],
  expectedCloseDate: ['expected close date', 'close date', 'expectedclosedate'],
  label: ['label', 'labels'],
};
export type ImportField = keyof typeof ALIASES;

                                                             
export function mapHeaders(header: string[]): Partial<Record<ImportField, number>> {
  const out: Partial<Record<ImportField, number>> = {};
  header.forEach((h, i) => {
    const n = h.trim().toLowerCase();
    for (const [field, names] of Object.entries(ALIASES)) if (names.includes(n) && out[field as ImportField] === undefined) out[field as ImportField] = i;
  });
  return out;
}
