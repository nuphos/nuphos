// A one-year token cannot ask for its usage, but Claude Code reports the plan limits
// while it works. The last such report is kept per agent and read when its usage is asked for.
import { db } from '@/lib/db'

import type { Collection } from 'mongodb'

/** The usage API's own shape, so the one normalizer reads it. */
export type ClaudeUsageBody = Record<
  'five_hour' | 'seven_day',
  { utilization: number; resets_at: string | null } | undefined
>

type RateLimitDoc = { _id: string; at: Date; usage: Partial<ClaudeUsageBody> }

const limits = (): Collection<RateLimitDoc> =>
  db().collection<RateLimitDoc>('agent_runtime_rate_limits')

type Window = { utilization?: unknown; resetsAt?: unknown }

/** Claude Code reports a fraction and Unix seconds; the usage API a percent and a date. */
export function usageFromRateLimit(info: unknown): Partial<ClaudeUsageBody> {
  const windows = (info as { unifiedWindows?: Record<string, Window | undefined> }).unifiedWindows
  const usage: Partial<ClaudeUsageBody> = {}

  for (const key of ['five_hour', 'seven_day'] as const) {
    const { utilization, resetsAt } = windows?.[key] ?? {}

    if (typeof utilization !== 'number') continue
    usage[key] = {
      utilization: Math.round(utilization * 1000) / 10,
      resets_at: typeof resetsAt === 'number' ? new Date(resetsAt * 1000).toISOString() : null,
    }
  }

  return usage
}

export async function saveRuntimeRateLimit(runtimeId: string, info: unknown): Promise<void> {
  const usage = usageFromRateLimit(info)

  if (Object.keys(usage).length === 0) return
  await limits().replaceOne({ _id: runtimeId }, { at: new Date(), usage }, { upsert: true })
}

/** A window that has reset since the report is read as unused. */
export function expireWindows(
  usage: Partial<ClaudeUsageBody>,
  nowMs: number,
): Partial<ClaudeUsageBody> {
  const live = { ...usage }

  for (const key of ['five_hour', 'seven_day'] as const) {
    const resetsAt = live[key]?.resets_at

    if (resetsAt && Date.parse(resetsAt) <= nowMs) live[key] = { utilization: 0, resets_at: null }
  }

  return live
}

/** The last report, in the shape a probe answers with. */
export async function savedRuntimeRateLimit(
  runtimeId: string,
  nowMs = Date.now(),
): Promise<{ usage: Partial<ClaudeUsageBody>; readAt: string } | undefined> {
  const doc = await limits().findOne({ _id: runtimeId })

  return doc ? { usage: expireWindows(doc.usage, nowMs), readAt: doc.at.toISOString() } : undefined
}
