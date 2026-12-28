import { z } from 'zod';
import { Audit } from './primitives';

export const DuplicateEntityType = z.enum(['contact', 'organization']);
export const DuplicateRuleCondition = z.object({ field: z.string().min(1).max(80) });
export const DuplicateRule = z.object({
  id: z.string().min(1).max(80),
  conditions: z.array(DuplicateRuleCondition).min(1).max(10),
});

export const DuplicateRuleSet = z.object({
  id: DuplicateEntityType,
  entityType: DuplicateEntityType,
  skipEmptyFields: z.boolean(),
  rules: z.array(DuplicateRule).max(20),
}).merge(Audit);

export const PutDuplicateRulesInput = z.object({
  skipEmptyFields: z.boolean(),
  rules: z.array(DuplicateRule).min(1).max(20),
});

export type DuplicateEntityType = z.infer<typeof DuplicateEntityType>;
export type DuplicateRule = z.infer<typeof DuplicateRule>;
export type DuplicateRuleSet = z.infer<typeof DuplicateRuleSet>;
export type PutDuplicateRulesInput = z.infer<typeof PutDuplicateRulesInput>;
