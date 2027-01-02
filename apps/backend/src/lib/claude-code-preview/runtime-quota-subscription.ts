import { z } from 'zod'

import { clampPercent, codexWindowWidth, onCodexCredits, unavailable } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota, RuntimeQuotaWindow } from './runtime-quota-shape'

const claudeWindow = z
  .object({
    utilization: z.number().optional(),
    resets_at: z.string().nullable().optional(),
  })
  .nullable()
  .optional()

const claudeUsageSchema = z
  .object({
    five_hour: claudeWindow,
    seven_day: claudeWindow,
    seven_day_opus: claudeWindow,
    seven_day_sonnet: claudeWindow,
  })
  .passthrough()

const codexWindow = z
  .object({
    used_percent: z.number().optional(),
    limit_window_seconds: z.number().optional(),
    // An absurd value would throw in toISOString; read it as no reset time.
    reset_after_seconds: z.number().min(0).max(31_536_000).optional().catch(undefined),
  })
  .nullable()
  .optional()

const codexUsageSchema = z
  .object({
    plan_type: z.string().optional(),
    rate_limit: z
      .object({ primary_window: codexWindow, secondary_window: codexWindow })
      .nullable()
      .optional(),
  })
  .passthrough()

type ClaudeWindowKey = 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet'
const CLAUDE_WINDOWS: [ClaudeWindowKey, Pick<RuntimeQuotaWindow, 'label' | 'hours' | 'scope'>][] = [
  ['five_hour', { label: '5-hour', hours: 5 }],
  ['seven_day', { label: 'Weekly', hours: 168 }],
  ['seven_day_opus', { label: 'Weekly · Opus', hours: 168, scope: 'Opus' }],
  ['seven_day_sonnet', { label: 'Weekly · Sonnet', hours: 168, scope: 'Sonnet' }],
]

export function normalizeClaudeUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = claudeUsageSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const windows: RuntimeQuotaWindow[] = []

  for (const [key, naming] of CLAUDE_WINDOWS) {
    const window = parsed.data[key]

    if (!window || typeof window.utilization !== 'number') continue
    windows.push({
      id: key,
      ...naming,
      usedPercent: clampPercent(window.utilization),
      resetsAt: window.resets_at ?? null,
    })
  }

  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: windows.length > 0,
    ...(windows.length ? {} : { reason: 'No usage windows reported' }),
    windows,
  }
}

export function normalizeCodexUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = codexUsageSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const fetchedMs = Date.parse(fetchedAt)
  const windows: RuntimeQuotaWindow[] = []
  const entries = [
    ['primary', parsed.data.rate_limit?.primary_window, 'Primary'],
    ['secondary', parsed.data.rate_limit?.secondary_window, 'Secondary'],
  ] as const

  for (const [id, window, fallback] of entries) {
    if (!window || typeof window.used_percent !== 'number') continue
    windows.push({
      id,
      ...codexWindowWidth(window.limit_window_seconds, fallback),
      usedPercent: clampPercent(window.used_percent),
      resetsAt:
        typeof window.reset_after_seconds === 'number'
          ? new Date(fetchedMs + window.reset_after_seconds * 1000).toISOString()
          : null,
    })
  }

  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: windows.length > 0,
    ...(windows.length ? {} : { reason: 'No usage windows reported' }),
    ...(parsed.data.plan_type ? { plan: parsed.data.plan_type } : {}),
    ...(onCodexCredits(parsed.data.credits) ? { onCredits: true as const } : {}),
    windows,
  }
}

/** Pi reports the subscription it is signed in to: the device names it and sends that provider's own answer. */
export function normalizePiUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const { via, usage } = (body ?? {}) as { via?: unknown; usage?: unknown }

  if (via === 'anthropic') return normalizeClaudeUsage(instance, usage, fetchedAt)
  if (via === 'openai-codex') return normalizeCodexUsage(instance, usage, fetchedAt)

  return unavailable(instance, fetchedAt, 'Unrecognized usage response')
}
