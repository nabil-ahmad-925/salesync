import type { CrmEvent } from '../types/event';
import type { StatMetric } from '../types/stats';

export interface MetricHit { metric: StatMetric; valueSum: number }

// Metrics with a genuine, event-level pipelineId: deals always carry their pipeline, and a
// meeting only carries one when it is linked to a deal (see activities handler). Reached,
// replies and leads_created have no pipeline concept in the data model (Contact and Lead are
// not pipeline-scoped), so they are never split by pipeline, only by channel and owner.
export const PIPELINE_SCOPED_METRICS: ReadonlySet<StatMetric> = new Set(['meetings_booked', 'deals_created', 'deals_won', 'deals_lost', 'won_value']);

export function metricsFor(e: Pick<CrmEvent, 'type' | 'meta'>): MetricHit[] {
  if (e.meta?.mirror === true) return [];
  const value = typeof e.meta?.value === 'number' ? e.meta.value : 0;
  switch (e.type) {
    case 'outreach_sent': return [{ metric: 'reached', valueSum: 0 }];
    case 'reply_received': return [{ metric: 'replies', valueSum: 0 }];
    case 'lead_created': return [{ metric: 'leads_created', valueSum: 0 }];
    case 'meeting_booked': return [{ metric: 'meetings_booked', valueSum: 0 }];
    case 'deal_created': return [{ metric: 'deals_created', valueSum: 0 }];
    case 'deal_won': return [{ metric: 'deals_won', valueSum: 0 }, { metric: 'won_value', valueSum: value }];
    case 'deal_lost': return [{ metric: 'deals_lost', valueSum: 0 }];
    default: return [];
  }
}

// Builds every stats PK a metric hit should be added to: channel x owner x pipeline, each
// either the real value or ALL. A metric outside PIPELINE_SCOPED_METRICS is never split by
// pipeline (pipelineId is forced to ALL), because no reliable pipelineId exists for it; writing
// pipeline-specific rows for it would fabricate an attribution the event model does not have.
export function statKeys(metric: StatMetric, channelId: string | null, ownerId: string | null, pipelineId: string | null = null): string[] {
  const combos = new Set<string>();
  const pipelineValues = PIPELINE_SCOPED_METRICS.has(metric) ? [pipelineId, 'ALL'] : ['ALL'];
  for (const c of [channelId, 'ALL']) for (const o of [ownerId, 'ALL']) for (const p of pipelineValues) if (c && o && p) combos.add(`${metric}#${c}#${o}#${p}`);
  return [...combos];
}
