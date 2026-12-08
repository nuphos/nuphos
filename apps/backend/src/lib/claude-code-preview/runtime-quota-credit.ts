// A Box Nuphos made comes with an OpenRouter key of its own, capped at GIFT_USD, which its
// OpenCode spends on the free model (box-openrouter). OpenCode reports no usage, so the
// Box's OpenCode shows the key's spending instead, as one window measured in dollars.

import { readOpenRouterKey } from '@/lib/agent/devices/box-openrouter'
import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { getAgentDevice } from '@/lib/agent/devices/store'
import { logError } from '@/lib/observability'

import { clampPercent } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota-shape'
import type { OpenRouterKeyUsage } from '@/lib/agent/devices/box-openrouter'

export const FREE_CREDIT_WINDOW = 'free_credit'
/** Every open composer polls the quota; a minute-old balance is fresh enough to warn with. */
const HOLD_MS = 60_000

export type BoxCreditDeps = {
  keyHash: (instance: RuntimeInstance) => Promise<string | undefined>
  read: (hash: string) => Promise<OpenRouterKeyUsage | undefined>
  now: () => number
}

async function boxKeyHash(instance: RuntimeInstance): Promise<string | undefined> {
  const ref = parseLocalRuntimeId(instance.id)

  if (!ref) return undefined

  return (await getAgentDevice(ref.userId, ref.deviceId))?.box?.openRouterKeyHash
}

const defaultDeps: BoxCreditDeps = { keyHash: boxKeyHash, read: readOpenRouterKey, now: Date.now }

const cache = new Map<
  string,
  { expires: number; result: Promise<OpenRouterKeyUsage | undefined> }
>()

/** The key's spending, asked of OpenRouter at most once a minute; undefined when it cannot say. */
function keyUsage(hash: string, deps: BoxCreditDeps): Promise<OpenRouterKeyUsage | undefined> {
  const now = deps.now()
  const held = cache.get(hash)

  if (held && held.expires > now) return held.result
  for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key)
  const result = deps.read(hash).catch((error: unknown) => {
    // A slow OpenRouter only hides the meter for a minute; anything else may need a look.
    const slow = error instanceof Error && error.name === 'TimeoutError'

    logError(
      'agent.box.openrouter_usage_failed',
      error,
      { openrouter_key_hash: hash },
      slow ? 'warn' : 'error',
    )

    return undefined
  })

  cache.set(hash, { expires: now + HOLD_MS, result })

  return result
}

export function clearBoxCreditCache() {
  cache.clear()
}

/** The free credit as a usage window; it never resets. */
export function creditQuota(
  instance: RuntimeInstance,
  { usage, limit, remaining }: OpenRouterKeyUsage,
  fetchedAt: string,
): RuntimeQuota {
  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: true,
    windows: [
      {
        id: FREE_CREDIT_WINDOW,
        label: 'Free credit',
        usedPercent: clampPercent((usage / limit) * 100),
        resetsAt: null,
        remainingUsd: remaining,
        limitUsd: limit,
      },
    ],
  }
}

/** The key is written to the Box's own OpenCode, not to another OpenCode added beside it. */
const onGiftedBox = (instance: RuntimeInstance) =>
  instance.provider === 'opencode' &&
  instance.kind === 'local' &&
  Boolean(instance.local?.box) &&
  !instance.local?.instanceId

/**
 * Each Box's OpenCode with the free credit its key has left, in place of "does not report
 * usage". Every other agent, and a Box whose key cannot be read, keeps its own reading.
 */
export function withBoxCredit(
  quotas: RuntimeQuota[],
  instances: RuntimeInstance[],
  deps: BoxCreditDeps = defaultDeps,
): Promise<RuntimeQuota[]> {
  return Promise.all(
    quotas.map(async (quota) => {
      const instance = instances.find((entry) => entry.id === quota.runtimeId)

      if (!instance || !onGiftedBox(instance)) return quota
      const hash = await deps.keyHash(instance).catch(() => {})
      const usage = hash ? await keyUsage(hash, deps) : undefined

      return usage ? creditQuota(instance, usage, new Date(deps.now()).toISOString()) : quota
    }),
  )
}
