import { z } from 'zod'

import { logError } from '@/lib/observability'

import { runtimeLabel } from './runtime-provider'
import { normalizeGrokUsage } from './runtime-quota-grok'
import { recordRuntimeQuotaSample } from './runtime-quota-history'
import { probeRuntimeQuota } from './runtime-quota-probe'
import { clampPercent, codexWindowLabel, onCodexCredits, unavailable } from './runtime-quota-shape'
import { normalizeWindowsUsage } from './runtime-quota-windows'
import { RuntimeCapabilityError } from './team-openab-runtime'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuotaReading } from './runtime-quota-probe'
import type { RuntimeQuota, RuntimeQuotaWindow } from './runtime-quota-shape'

export type { RuntimeQuota, RuntimeQuotaWindow } from './runtime-quota-shape'

// Usage windows are five hours and a week wide, and the providers rate-limit
// the endpoints that report them: Anthropic's answers 429 to a minute-paced
// caller and keeps answering 429 while it is asked again. So anything the
// provider itself answered — a usable reading or its own refusal — is held for
// ten minutes, which is as fresh as these numbers ever need to be.
const PROVIDER_HOLD_MS = 600_000
// Everything else never reached the provider: an offline agent, an image
// without the job, a lost connection. Asking again costs one local job, so an
// agent that comes back shows its usage in seconds rather than minutes.
const RETRY_HOLD_MS = 30_000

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
    reset_after_seconds: z.number().optional(),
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
const CLAUDE_WINDOWS: [ClaudeWindowKey, string][] = [
  ['five_hour', '5-hour'],
  ['seven_day', 'Weekly'],
  ['seven_day_opus', 'Weekly · Opus'],
  ['seven_day_sonnet', 'Weekly · Sonnet'],
]

export function normalizeClaudeUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = claudeUsageSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const windows: RuntimeQuotaWindow[] = []

  for (const [key, label] of CLAUDE_WINDOWS) {
    const window = parsed.data[key]

    if (!window || typeof window.utilization !== 'number') continue
    windows.push({
      id: key,
      label,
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
      label: codexWindowLabel(window.limit_window_seconds, fallback),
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

const NORMALIZE = {
  'claude-code': normalizeClaudeUsage,
  codex: normalizeCodexUsage,
  grok: normalizeGrokUsage,
  hermes: normalizeWindowsUsage,
  dsh: normalizeWindowsUsage,
  pi: normalizePiUsage,
} as const

export type RuntimeQuotaDeps = {
  probe: typeof probeRuntimeQuota
  record?: (quota: RuntimeQuota) => Promise<void>
}
const defaultDeps: RuntimeQuotaDeps = {
  probe: probeRuntimeQuota,
  record: recordRuntimeQuotaSample,
}

type Held = { quota: RuntimeQuota; holdMs: number }

/** The history is a by-product of a reading; losing a row must not cost the answer. */
const record = (quota: RuntimeQuota, deps: RuntimeQuotaDeps) =>
  void deps.record?.(quota).catch((error: unknown) => {
    logError('agent.runtime_quota.record_failed', error, { runtime_id: quota.runtimeId })
  })

async function fetchUncached(
  teamId: string,
  instance: RuntimeInstance,
  deps: RuntimeQuotaDeps,
): Promise<Held> {
  const fetchedAt = new Date().toISOString()
  const retry = (reason: string): Held => ({
    quota: unavailable(instance, fetchedAt, reason),
    holdMs: RETRY_HOLD_MS,
  })
  let reading: RuntimeQuotaReading

  try {
    reading = await deps.probe(teamId, instance)
  } catch (error) {
    // A capability error is our own sentence about an agent that needs
    // updating, so it is worth showing. Other transport exceptions carry
    // internal hosts and ports and are only safe to log.
    if (error instanceof RuntimeCapabilityError) return retry(error.message)
    logError('agent.runtime_quota.probe_failed', error, {
      team_id: teamId,
      runtime_id: instance.id,
    })

    return retry('Usage lookup failed')
  }
  if ('error' in reading) {
    const held =
      reading.asked === true
        ? { quota: unavailable(instance, fetchedAt, reading.error), holdMs: PROVIDER_HOLD_MS }
        : retry(reading.error)

    return reading.offline ? { ...held, quota: { ...held.quota, offline: true } } : held
  }
  const quota = NORMALIZE[instance.provider as keyof typeof NORMALIZE](
    instance,
    reading.usage,
    reading.readAt ?? fetchedAt,
  )

  record(quota, deps)

  const { plan, accountKey } = reading

  return {
    quota: {
      ...quota,
      ...(plan && !quota.plan ? { plan } : {}),
      ...(accountKey && { accountKey }),
    },
    holdMs: PROVIDER_HOLD_MS,
  }
}

/** An agent on the owner's own computer reads its own account and reports the
 *  answer with its presence, so there is nothing for Nuphos to ask: normalize
 *  what arrived, the same way a probe's reading is normalized. */
function localQuota(instance: RuntimeInstance, deps: RuntimeQuotaDeps): RuntimeQuota {
  const usage = instance.local?.usage

  if (usage === undefined)
    return unavailable(
      instance,
      new Date().toISOString(),
      instance.local?.signedIn === false
        ? `Sign in to ${runtimeLabel(instance.provider)} on that computer`
        : 'That computer has not reported usage yet',
    )

  // The instant that computer asked the provider, not the instant this route
  // ran: Codex reports its windows as offsets from the question, so every later
  // poll over the same body would push "resets in …" further out.
  const readAt = instance.local?.usageAt ?? new Date().toISOString()

  const quota = NORMALIZE[instance.provider as keyof typeof NORMALIZE](instance, usage, readAt)

  // Kept once per instant that computer read it; without one, every poll would add a row.
  if (instance.local?.usageAt) record(quota, deps)

  return quota
}

const cache = new Map<string, { expires: number; result: Promise<RuntimeQuota> }>()

/** `signIn` names the agent's latest completed sign-in. A new one changes what the
 *  agent can read, so it starts a fresh entry on every replica instead of serving a
 *  "Sign in required" held from before it. */
export function fetchRuntimeQuota(
  teamId: string,
  instance: RuntimeInstance,
  now: () => number = Date.now,
  deps: RuntimeQuotaDeps = defaultDeps,
  signIn = '',
): Promise<RuntimeQuota> {
  // Answered from the instance alone, so there is nothing to ask and nothing to
  // hold: an agent re-enabled a moment ago must not read as disabled for the
  // length of a cache entry.
  // Antigravity reports no usage to a client, only an exhausted quota.
  if (!(instance.provider in NORMALIZE))
    return Promise.resolve(
      unavailable(
        instance,
        new Date().toISOString(),
        `${runtimeLabel(instance.provider)} does not report usage`,
      ),
    )
  if (instance.kind === 'local') return Promise.resolve(localQuota(instance, deps))
  if (instance.status === 'disabled')
    return Promise.resolve(unavailable(instance, new Date().toISOString(), 'Agent is disabled'))
  const key = `${teamId}:${instance.id}:${signIn}`
  const previous = cache.get(key)

  if (previous && previous.expires > now()) return previous.result
  for (const [id, entry] of cache) if (entry.expires <= now()) cache.delete(id)
  const held = fetchUncached(teamId, instance, deps)
  // The hold the reading earns is known only once it arrives, so the entry
  // starts with the shorter one and the reading extends it.
  const entry = { expires: now() + RETRY_HOLD_MS, result: held.then((h) => h.quota) }

  cache.set(key, entry)
  void held.then((h) => {
    if (cache.get(key) === entry) entry.expires = now() + h.holdMs
  })

  return entry.result
}

export function clearRuntimeQuotaCache() {
  cache.clear()
}
