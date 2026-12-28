import type { S3Event } from 'aws-lambda';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../../shared/db/client';
import { channelRepo, fieldOptionRepo, labelRepo, userRepo } from '../../shared/db/repos';
import { nowIso, normalize } from '../../shared/db/util';
import { HttpError } from '../../shared/http/errors';
import { getObjectText } from '../../shared/services';
import { mapHeaders, parseCsv, type ImportField } from '../../shared/csv';
import { createContact, getOrCreateOrg, findContactIdByEmail } from '../../shared/domain/contacts';
import { createLead } from '../../shared/domain/leads';
import { CreateContactInput } from '../../shared/types/contact';
import { CreateLeadInput } from '../../shared/types/lead';
import { runWithTenant } from '../../shared/db/tenant-context';

type Cell = (r: string[], f: ImportField) => string;

async function importContactRow(r: string[], cell: Cell, job: Record<string, unknown>, ctx: { statuses: Awaited<ReturnType<typeof fieldOptionRepo.all>>; channels: Awaited<ReturnType<typeof channelRepo.all>> }): Promise<void> {
  let first = cell(r, 'firstName'); let last = cell(r, 'lastName');
  if (!first && cell(r, 'name')) { const parts = cell(r, 'name').split(/\s+/); first = parts.shift() ?? ''; last = parts.join(' '); }
  const email = cell(r, 'email').toLowerCase();
  if (!first && email) first = email.split('@')[0] ?? email;
  if (!first) throw new Error('No name or email');
  const orgName = cell(r, 'organization');
  const org = orgName ? await getOrCreateOrg(orgName, job.createdBy as string) : null;
  const status = ctx.statuses.find((s) => s.fieldKey === 'contact.status' && normalize(s.label) === normalize(cell(r, 'status')));
  const channel = ctx.channels.find((c) => [normalize(c.name), c.key].includes(normalize(cell(r, 'channel')))) ?? ctx.channels.find((c) => c.id === job.defaultChannelId);
  const input = CreateContactInput.parse({
    firstName: first, lastName: last, ownerId: job.createdBy, organizationId: org?.id ?? null, statusId: status?.id ?? null, sourceChannelId: channel?.id ?? null,
    emails: email ? [{ value: email, label: 'work', primary: true }] : [], phones: cell(r, 'phone') ? [{ value: cell(r, 'phone'), label: 'work', primary: true }] : [],
    linkedinUrl: /^https?:\/\//.test(cell(r, 'linkedin')) ? cell(r, 'linkedin') : null,
  });
  await createContact(input, job.createdBy as string);
}

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
}

async function importLeadRow(r: string[], cell: Cell, job: Record<string, unknown>, ctx: { channels: Awaited<ReturnType<typeof channelRepo.all>>; labels: Awaited<ReturnType<typeof labelRepo.all>> }): Promise<void> {
  const title = cell(r, 'title') || cell(r, 'name') || cell(r, 'firstName');
  if (!title) throw new Error('No title found in title/name/firstName column');
  const orgName = cell(r, 'organization');
  const org = orgName ? await getOrCreateOrg(orgName, job.createdBy as string) : null;
  const email = cell(r, 'email').toLowerCase();
  const contactId = email ? await findContactIdByEmail(email) : null;
  const channel = ctx.channels.find((c) => [normalize(c.name), c.key].includes(normalize(cell(r, 'channel')))) ?? ctx.channels.find((c) => c.id === job.defaultChannelId);
  const labelCell = cell(r, 'label');
  const labelNames = labelCell ? labelCell.split(/[,;]/).map((l) => normalize(l)).filter(Boolean) : [];
  const labelIds = labelNames.length ? ctx.labels.filter((l) => labelNames.includes(normalize(l.name))).map((l) => l.id) : [];
  const valueCell = cell(r, 'value');
  let value: { amount: number; currency: string } | null = null;
  if (valueCell) {
    const amountRaw = valueCell.replace(/[^0-9.-]/g, '');
    const amount = amountRaw ? Number(amountRaw) : NaN;
    if (!Number.isFinite(amount)) throw new Error('Lead value is not a valid number');
    const currencyRaw = cell(r, 'currency').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyRaw)) throw new Error('A lead value requires a valid three-letter currency code');
    value = { amount, currency: currencyRaw };
  }
  const closeDateCell = cell(r, 'expectedCloseDate');
  if (closeDateCell && !isValidCalendarDate(closeDateCell)) throw new Error('expectedCloseDate is not a valid calendar date');
  const input = CreateLeadInput.parse({
    title, ownerId: (job.defaultOwnerId as string | null) ?? (job.createdBy as string), organizationId: org?.id ?? null,
    contactId, sourceChannelId: channel?.id ?? null, sourceOrigin: 'import', labelIds,
    value,
    expectedCloseDate: closeDateCell || null,
  });
  await createLead(input, job.createdBy as string);
}


export const handler = async (event: S3Event): Promise<void> => {
  for (const rec of event.Records) {
    const key = decodeURIComponent(rec.s3.object.key.replace(/\+/g, ' '));
    const match = /^imports\/([^/]+)\/([0-9A-Z]{26})\.csv$/.exec(key);
    if (!match) continue;
    const [, tenantId, id] = match;
    await runWithTenant(tenantId!, async () => {
    const jobKey = { PK: `IMPORT#${id}`, SK: 'META' };
    const job = (await doc.send(new GetCommand({ TableName: tables.imports, Key: jobKey }))).Item;
    if (!job) return;
    const kind = (job.kind as string) === 'lead' ? 'lead' : 'contact';
    const save = (patch: Record<string, unknown>) => {
      const names: Record<string, string> = {}; const values: Record<string, unknown> = {};
      const sets = Object.entries({ ...patch, updatedAt: nowIso() }).map(([k, v], i) => { names[`#k${i}`] = k; values[`:v${i}`] = v; return `#k${i} = :v${i}`; });
      return doc.send(new UpdateCommand({ TableName: tables.imports, Key: jobKey, UpdateExpression: `SET ${sets.join(', ')}`, ExpressionAttributeNames: names, ExpressionAttributeValues: values }));
    };
    await save({ status: 'running' });
    const errors: { row: number; message: string }[] = [];
    let created = 0; let skipped = 0; let total = 0;
    try {
      const [header, ...rows] = parseCsv(await getObjectText(key));
      if (!header) throw new Error('The file is empty');
      const col = mapHeaders(header);
      if (kind === 'contact' && col.email === undefined && col.name === undefined && col.firstName === undefined) throw new Error('No name or email column found');
      if (kind === 'lead' && col.title === undefined && col.name === undefined && col.firstName === undefined) throw new Error('No title column found');
      const [statuses, channels, labels] = await Promise.all([fieldOptionRepo.all('CONFIG#FIELDOPT'), channelRepo.all('CONFIG#CHANNEL'), labelRepo.all('CONFIG#LABEL')]);
      const defaultOwner = job.defaultOwnerId ? await userRepo.get(job.defaultOwnerId as string) : null;
      const validatedJob = { ...job, defaultOwnerId: defaultOwner && defaultOwner.isActive && defaultOwner.tenantId === tenantId ? defaultOwner.id : null };
      const cell: Cell = (r, f) => (col[f] === undefined ? '' : (r[col[f]!] ?? '').trim());
      for (const [i, r] of rows.entries()) {
        total++;
        try {
          if (kind === 'lead') await importLeadRow(r, cell, validatedJob, { channels, labels });
          else await importContactRow(r, cell, validatedJob, { statuses, channels });
          created++;
        } catch (err) {
          if (err instanceof HttpError && err.code === 'duplicate') skipped++;
          else { skipped++; if (errors.length < 100) errors.push({ row: i + 2, message: String((err as Error).message).slice(0, 200) }); }
        }
        if (total % 100 === 0) await save({ total, created, skipped });
      }
      await save({ status: 'done', total, created, skipped, errors });
    } catch (err) {
      await save({ status: 'failed', total, created, skipped, errors: [...errors, { row: 0, message: String((err as Error).message).slice(0, 200) }] });
    }
    });
  }
};
