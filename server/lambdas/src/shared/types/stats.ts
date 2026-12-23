import { z } from 'zod';

export const METRICS = ['reached', 'replies', 'leads_created', 'meetings_booked', 'deals_created', 'deals_won', 'deals_lost', 'won_value'] as const;
export const StatMetric = z.enum(METRICS);
export const StatDay = z.object({
  metric: StatMetric, channelId: z.string(), ownerId: z.string(), date: z.string(),
  count: z.number(), valueSum: z.number(),
});
export type StatMetric = z.infer<typeof StatMetric>;
export type StatDay = z.infer<typeof StatDay>;
