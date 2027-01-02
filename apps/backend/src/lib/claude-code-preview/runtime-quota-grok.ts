import { z } from 'zod'

import { clampPercent, unavailable } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota-shape'

// Grok answers its own ACP `_x.ai/billing` with the subscription's credit use
// for the current period. Its protobuf JSON leaves a zero out, so an account
// that has used nothing yet sends no creditUsagePercent at all.
const grokUsageSchema = z
  .object({
    config: z.object({
      creditUsagePercent: z.number().default(0),
      currentPeriod: z
        .object({ type: z.string().optional(), end: z.string().optional() })
        .optional(),
    }),
  })
  .passthrough()

const GROK_PERIODS: Record<string, { label: string; hours: number }> = {
  USAGE_PERIOD_TYPE_DAILY: { label: 'Daily', hours: 24 },
  USAGE_PERIOD_TYPE_WEEKLY: { label: 'Weekly', hours: 168 },
  USAGE_PERIOD_TYPE_MONTHLY: { label: 'Monthly', hours: 720 },
}

export function normalizeGrokUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = grokUsageSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const { creditUsagePercent, currentPeriod } = parsed.data.config

  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: true,
    windows: [
      {
        id: 'period',
        ...(GROK_PERIODS[currentPeriod?.type ?? ''] ?? { label: 'Current period' }),
        usedPercent: clampPercent(creditUsagePercent),
        resetsAt: currentPeriod?.end ?? null,
      },
    ],
  }
}
