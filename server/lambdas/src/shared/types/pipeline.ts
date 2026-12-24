import { z } from 'zod';
import type { DynamoPrimaryKey } from './primitives';
import { Id, Audit } from './primitives';

export const Pipeline = z.object({
  id: Id,
  name: z.string().min(1).max(100),
  order: z.number().int().nonnegative(),
  isVisible: z.boolean(),
  defaultChannelId: Id.nullable(),
  dealProbabilityEnabled: z.boolean(),
}).merge(Audit);
export const Stage = z.object({
  id: Id,
  pipelineId: Id,
  name: z.string().min(1).max(100),
  order: z.number().int().nonnegative(),
  probability: z.number().min(0).max(100),
  rottenAfterDays: z.number().int().positive().nullable(),
});
export const CreatePipelineInput = z.object({
  name: Pipeline.shape.name,
  isVisible: z.boolean().default(true),
  defaultChannelId: Id.nullable().default(null),
  dealProbabilityEnabled: z.boolean().default(false),
  stages: z.array(Stage.pick({ name: true, probability: true, rottenAfterDays: true }).partial({ probability: true, rottenAfterDays: true })).max(30).optional(),
});
export const UpdatePipelineInput = z.object({
  name: Pipeline.shape.name.optional(),
  isVisible: z.boolean().optional(),
  defaultChannelId: Id.nullable().optional(),
  dealProbabilityEnabled: z.boolean().optional(),
});
                                                                                          
export const PutStagesInput = z.object({
  stages: z.array(z.object({
    id: Id.optional(),
    name: z.string().min(1).max(100),
    probability: z.number().min(0).max(100).default(100),
    rottenAfterDays: z.number().int().positive().nullable().default(null),
  })).min(1).max(30),
                                                                                            
  moveDealsTo: z.record(Id, Id).optional(),
});
export const ReorderPipelinesInput = z.object({ ids: z.array(Id) });
export type Pipeline = z.infer<typeof Pipeline>;
export type Stage = z.infer<typeof Stage>;
export type StoredPipeline = Pipeline & DynamoPrimaryKey;
export type StoredStage = Stage & DynamoPrimaryKey;
export type CreatePipelineInput = z.infer<typeof CreatePipelineInput>;
export type PutStagesInput = z.infer<typeof PutStagesInput>;
