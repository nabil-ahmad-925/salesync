import { contactRepo, orgRepo } from '../db/repos';
import { normalize } from '../db/util';
import { badRequest } from '../http/errors';
import type { Contact } from '../types/contact';
import type { Organization } from '../types/organization';
import type { DuplicateEntityType, DuplicateRule, DuplicateRuleSet } from '../types/duplicate-rules';

export const DUPLICATE_FIELDS: Record<DuplicateEntityType, { key: string; label: string }[]> = {
  contact: [
    { key: 'name', label: 'Name' },
    { key: 'organizationId', label: 'Organization' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'linkedinUrl', label: 'LinkedIn URL' },
    { key: 'role', label: 'Role' },
    { key: 'statusId', label: 'Status' },
    { key: 'sourceChannelId', label: 'Source channel' },
    { key: 'ownerId', label: 'Owner' },
    { key: 'labelIds', label: 'Labels' },
  ],
  organization: [
    { key: 'name', label: 'Name' },
    { key: 'website', label: 'Website' },
    { key: 'linkedinUrl', label: 'LinkedIn URL' },
    { key: 'address', label: 'Address' },
    { key: 'industryId', label: 'Industry' },
    { key: 'ownerId', label: 'Owner' },
    { key: 'labelIds', label: 'Labels' },
  ],
};

export function defaultDuplicateRules(entityType: DuplicateEntityType): Pick<DuplicateRuleSet, 'id' | 'entityType' | 'skipEmptyFields' | 'rules'> {
  if (entityType === 'contact') return {
    id: 'contact', entityType, skipEmptyFields: true,
    rules: [
      { id: 'name-organization', conditions: [{ field: 'name' }, { field: 'organizationId' }] },
      { id: 'name-email', conditions: [{ field: 'name' }, { field: 'email' }] },
      { id: 'name-phone', conditions: [{ field: 'name' }, { field: 'phone' }] },
    ],
  };
  return { id: 'organization', entityType, skipEmptyFields: true, rules: [] };
}

export function validateDuplicateRules(entityType: DuplicateEntityType, rules: DuplicateRule[]): void {
  const allowedFields = new Set(DUPLICATE_FIELDS[entityType].map((field) => field.key));
  for (const rule of rules) {
    if (new Set(rule.conditions.map((condition) => condition.field)).size !== rule.conditions.length) throw badRequest(`Rule "${rule.id}" contains a field more than once`);
    for (const condition of rule.conditions) if (!allowedFields.has(condition.field)) throw badRequest(`Field "${condition.field}" is not available for ${entityType}`);
  }
  if (new Set(rules.map((rule) => rule.id)).size !== rules.length) throw badRequest('Rule IDs must be unique');
}

type DuplicateItem = Contact | Organization;
export interface DuplicateGroup<T> { items: T[]; matchedRuleIds: string[] }
export interface DuplicatePreview<T> { groups: DuplicateGroup<T>[]; scanned: number; truncated: boolean }

function comparable(value: string, field: string): string {
  const trimmed = value.trim();
  if (field === 'email') return trimmed.toLowerCase();
  if (field === 'phone') return trimmed.replace(/[^\d+]/g, '');
  if (field === 'website' || field === 'linkedinUrl') return trimmed.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
  return normalize(trimmed);
}

function valuesFor(entityType: DuplicateEntityType, item: DuplicateItem, field: string): string[] {
  if (entityType === 'contact') {
    const contact = item as Contact;
    if (field === 'email') return contact.emails.map((x) => comparable(x.value, field)).filter(Boolean);
    if (field === 'phone') return contact.phones.map((x) => comparable(x.value, field)).filter(Boolean);
    if (field === 'labelIds') return contact.labelIds;
    if (field === 'name') return [comparable(contact.name, field)];
    if (field === 'organizationId') return contact.organizationId ? [contact.organizationId] : [];
    if (field === 'linkedinUrl') return contact.linkedinUrl ? [comparable(contact.linkedinUrl, field)] : [];
    if (field === 'role') return contact.role ? [comparable(contact.role, field)] : [];
    if (field === 'statusId') return contact.statusId ? [contact.statusId] : [];
    if (field === 'sourceChannelId') return contact.sourceChannelId ? [contact.sourceChannelId] : [];
    if (field === 'ownerId') return [contact.ownerId];
    return [];
  }

  const organization = item as Organization;
  if (field === 'name') return [comparable(organization.name, field)];
  if (field === 'website') return organization.website ? [comparable(organization.website, field)] : [];
  if (field === 'linkedinUrl') return organization.linkedinUrl ? [comparable(organization.linkedinUrl, field)] : [];
  if (field === 'address') return organization.address?.formatted ? [comparable(organization.address.formatted, field)] : [];
  if (field === 'industryId') return organization.industryId ? [organization.industryId] : [];
  if (field === 'ownerId') return [organization.ownerId];
  if (field === 'labelIds') return organization.labelIds;
  return [];
}

function ruleKeys(entityType: DuplicateEntityType, item: DuplicateItem, rule: DuplicateRule, skipEmptyFields: boolean): string[] {
  let combinations: string[][] = [[]];
  for (const condition of rule.conditions) {
    const values = [...new Set(valuesFor(entityType, item, condition.field))];
    if (skipEmptyFields && values.length === 0) return [];
    const candidates = values.length ? values : [''];
    combinations = combinations.flatMap((prefix) => candidates.map((value) => [...prefix, value]));
  }
  return combinations.map((values) => JSON.stringify(values));
}

async function loadItems<T>(readPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await readPage(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor && items.length < 20_000);
  return { items: items.slice(0, 20_000), truncated: !!cursor };
}

export async function previewDuplicates(entityType: DuplicateEntityType, ruleSet: Pick<DuplicateRuleSet, 'rules' | 'skipEmptyFields'>): Promise<DuplicatePreview<DuplicateItem>> {
  const loaded = entityType === 'contact'
    ? await loadItems((cursor) => contactRepo.query({ index: 'GSI2', pk: 'TYPE#CONTACT', limit: 100, cursor }))
    : await loadItems((cursor) => orgRepo.query({ index: 'GSI2', pk: 'TYPE#ORG', limit: 100, cursor }));
  const records = loaded.items;
  const parents = new Map(records.map((item) => [item.id, item.id]));
  const rulesByItem = new Map<string, Set<string>>();
  const find = (id: string): string => {
    const parent = parents.get(id)!;
    if (parent === id) return id;
    const root = find(parent); parents.set(id, root); return root;
  };
  const union = (a: string, b: string) => { const rootA = find(a); const rootB = find(b); if (rootA !== rootB) parents.set(rootB, rootA); };

  for (const rule of ruleSet.rules) {
    const buckets = new Map<string, Set<string>>();
    for (const item of records) {
      for (const key of ruleKeys(entityType, item, rule, ruleSet.skipEmptyFields)) {
        const bucket = buckets.get(key) ?? new Set<string>(); bucket.add(item.id); buckets.set(key, bucket);
      }
    }
    for (const ids of buckets.values()) {
      if (ids.size < 2) continue;
      const matches = [...ids];
      for (const id of matches) {
        const found = rulesByItem.get(id) ?? new Set<string>(); found.add(rule.id); rulesByItem.set(id, found);
      }
      for (let i = 1; i < matches.length; i++) union(matches[0]!, matches[i]!);
    }
  }

  const grouped = new Map<string, DuplicateItem[]>();
  const matchedRules = new Map<string, Set<string>>();
  for (const item of records) {
    const root = find(item.id);
    const group = grouped.get(root) ?? []; group.push(item); grouped.set(root, group);
    for (const ruleId of rulesByItem.get(item.id) ?? []) {
      const ids = matchedRules.get(root) ?? new Set<string>(); ids.add(ruleId); matchedRules.set(root, ids);
    }
  }
  const groups = [...grouped.entries()].filter(([, items]) => items.length > 1)
    .map(([root, items]) => ({ items, matchedRuleIds: [...(matchedRules.get(root) ?? [])] }));
  return { groups, scanned: records.length, truncated: loaded.truncated };
}
