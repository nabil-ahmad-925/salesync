import type { CrmEvent } from '../types/event';
import type { StatMetric } from '../types/stats';

export interface MetricHit { metric: StatMetric; valueSum: number }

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

export function statKeys(metric: StatMetric, channelId: string | null, ownerId: string | null, pipelineId: string | null = null): string[] {
  const combos = new Set<string>();
  const pipelineValues = PIPELINE_SCOPED_METRICS.has(metric) ? [pipelineId, 'ALL'] : ['ALL'];
  for (const c of [channelId, 'ALL']) for (const o of [ownerId, 'ALL']) for (const p of pipelineValues) if (c && o && p) combos.add(`${metric}#${c}#${o}#${p}`);
  return [...combos];
}
