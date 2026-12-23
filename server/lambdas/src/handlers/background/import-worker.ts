import type { S3Event } from 'aws-lambda';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { doc, tables } from '../../shared/db/client';
import { channelRepo, fieldOptionRepo } from '../../shared/db/repos';
import { nowIso, normalize } from '../../shared/db/util';
import { HttpError } from '../../shared/http/errors';
import { getObjectText } from '../../shared/services';
import { mapHeaders, parseCsv } from '../../shared/csv';
import { createContact, getOrCreateOrg } from '../../shared/domain/contacts';
import { CreateContactInput } from '../../shared/types/contact';
import { runWithTenant } from '../../shared/db/tenant-context';

                                                                                                                     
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
      if (col.email === undefined && col.name === undefined && col.firstName === undefined) throw new Error('No name or email column found');
      const [statuses, channels] = await Promise.all([fieldOptionRepo.all('CONFIG#FIELDOPT'), channelRepo.all('CONFIG#CHANNEL')]);
      const cell = (r: string[], f: keyof typeof col) => (col[f] === undefined ? '' : (r[col[f]!] ?? '').trim());
      for (const [i, r] of rows.entries()) {
        total++;
        try {
          let first = cell(r, 'firstName'); let last = cell(r, 'lastName');
          if (!first && cell(r, 'name')) { const parts = cell(r, 'name').split(/\s+/); first = parts.shift() ?? ''; last = parts.join(' '); }
          const email = cell(r, 'email').toLowerCase();
          if (!first && email) first = email.split('@')[0] ?? email;
          if (!first) { skipped++; errors.push({ row: i + 2, message: 'No name or email' }); continue; }
          const orgName = cell(r, 'organization');
          const org = orgName ? await getOrCreateOrg(orgName, job.createdBy as string) : null;
          const status = statuses.find((s) => s.fieldKey === 'contact.status' && normalize(s.label) === normalize(cell(r, 'status')));
          const channel = channels.find((c) => [normalize(c.name), c.key].includes(normalize(cell(r, 'channel')))) ?? channels.find((c) => c.id === job.defaultChannelId);
          const input = CreateContactInput.parse({
            firstName: first, lastName: last, ownerId: job.createdBy, organizationId: org?.id ?? null, statusId: status?.id ?? null, sourceChannelId: channel?.id ?? null,
            emails: email ? [{ value: email, label: 'work', primary: true }] : [], phones: cell(r, 'phone') ? [{ value: cell(r, 'phone'), label: 'work', primary: true }] : [],
            linkedinUrl: /^https?:\/\//.test(cell(r, 'linkedin')) ? cell(r, 'linkedin') : null,
          });
          await createContact(input, job.createdBy as string);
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
