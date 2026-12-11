import { logError } from '@/lib/observability'

import { runtimeLabel } from './runtime-provider'
import { normalizeAntigravityUsage } from './runtime-quota-antigravity'
import { normalizeGrokUsage } from './runtime-quota-grok'
import { recordRuntimeQuotaSample } from './runtime-quota-history'
import { isHostedLocalOnly, LOCAL_NORMALIZE } from './runtime-quota-local'
import { unavailable } from './runtime-quota-shape'
import {
  normalizeClaudeUsage,
  normalizeCodexUsage,
  normalizePiUsage,
} from './runtime-quota-subscription'
import { normalizeOpenCodeGoUsage, normalizeHermesUsage } from './runtime-quota-windows'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota-shape'

export { normalizeClaudeUsage, normalizeCodexUsage, normalizePiUsage }
export type { RuntimeQuota, RuntimeQuotaWindow } from './runtime-quota-shape'

const NORMALIZE = {
  antigravity: normalizeAntigravityUsage,
  'claude-code': normalizeClaudeUsage,
  codex: normalizeCodexUsage,
  grok: normalizeGrokUsage,
  ...LOCAL_NORMALIZE,
  hermes: normalizeHermesUsage,
  dsh: normalizeOpenCodeGoUsage,
  pi: normalizePiUsage,
} as const

export type RuntimeQuotaDeps = { record?: (quota: RuntimeQuota) => Promise<void> }
const defaultDeps: RuntimeQuotaDeps = { record: recordRuntimeQuotaSample }

/** The history is a by-product of a reading; losing a row must not cost the answer. */
const record = (quota: RuntimeQuota, deps: RuntimeQuotaDeps) =>
  void deps.record?.(quota).catch((error: unknown) => {
    logError('agent.runtime_quota.record_failed', error, { runtime_id: quota.runtimeId })
  })

/** An agent on the owner's own computer reads its own account and reports the
 *  answer with its presence, so there is nothing for Nuphos to ask: normalize
 *  what arrived. */
function localQuota(instance: RuntimeInstance, deps: RuntimeQuotaDeps): RuntimeQuota {
  const usage = instance.local?.usage

  if (usage === undefined)
    return unavailable(
      instance,
      new Date().toISOString(),
      instance.local?.signedIn === false
        ? `Sign in to ${runtimeLabel(instance.provider)} from the Runtimes page`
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

/** Only an agent on a computer reports usage; it sends the reading with its presence. */
export function fetchRuntimeQuota(
  instance: RuntimeInstance,
  deps: RuntimeQuotaDeps = defaultDeps,
): Promise<RuntimeQuota> {
  // Answered from the instance alone, so there is nothing to ask.
  // No quota to report: OpenCode has none of its own, and these are read only on a computer.
  if (!(instance.provider in NORMALIZE) || isHostedLocalOnly(instance))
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

  return Promise.resolve(
    unavailable(instance, new Date().toISOString(), 'Usage is read from a computer'),
  )
}
