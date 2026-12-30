// Whether a Bot can reply now, from what Nuphos already knows of it: one answer
// that every surface shows the same way (#3308). Nothing here is stored.
import { listRuntimeInstances } from '@/lib/claude-code-preview/runtime-catalog'
import { fetchRuntimeQuota } from '@/lib/claude-code-preview/runtime-quota'
import { usedUp } from '@/lib/claude-code-preview/runtime-quota-shape'
import { storedPick } from '@/lib/claude-code-preview/session-config-options'

import { spentAgents } from './db/participants'
import { liveAttachment } from './db/shared'
import { usageHeld } from './pending-message-types'
import { listPendingUserMessages } from './pending-queue'

import type { AgentConversation } from './db/shared'
import type { RuntimeInstance } from '@/lib/claude-code-preview/runtime-instances'
import type { RuntimeQuota } from '@/lib/claude-code-preview/runtime-quota-shape'

export type BotOfflineReason =
  | 'owner_removed'
  | 'runtime_deleted'
  | 'runtime_disabled'
  | 'computer_offline'
  | 'agent_unavailable'
  | 'sign_in_required'
  | 'usage_limit'

export type BotPresence =
  | { state: 'online' }
  | { state: 'busy' }
  | { state: 'offline'; reason: BotOfflineReason; resetsAt?: string }

/** A Bot's runtime as its owner's list has it: no instance when it is gone. */
export type BotRuntime = { instance?: RuntimeInstance; quota?: RuntimeQuota; model?: string }

export function botPresence(signals: {
  /** The Bot's owner has left the team. */
  ownerRemoved: boolean
  /** Null while the Bot names no runtime of its own. */
  runtime: BotRuntime | null
  /** A turn of the Bot's is running. */
  busy: boolean
  /** The spent usage limit keeping it from replying, if any (`usageHolds`). */
  usageHold?: { until?: string }
}): BotPresence {
  const offline = (reason: BotOfflineReason, resetsAt?: string): BotPresence => ({
    state: 'offline',
    reason,
    ...(resetsAt ? { resetsAt } : {}),
  })
  const { instance, quota, model } = signals.runtime ?? {}

  if (signals.ownerRemoved) return offline('owner_removed')
  if (signals.runtime && !instance) return offline('runtime_deleted')
  // An offline agent with a reason is on a connected computer.
  if (instance?.local && !instance.local.online)
    return offline(instance.local.probeError ? 'agent_unavailable' : 'computer_offline')
  if (instance?.local?.signedIn === false) return offline('sign_in_required')
  const spent = usedUp(quota, model)

  if (spent) return offline('usage_limit', spent.resetsAt)

  // A refusal says so before any quota read does, and a cloud runtime's quota is never read.
  if (signals.usageHold) return offline('usage_limit', signals.usageHold.until)

  return { state: signals.busy ? 'busy' : 'online' }
}

/**
 * The spent usage limit keeping each Bot from replying: the one its queue waits out, or one
 * that no reset ends, which leaves nothing in the queue (#8995).
 */
export async function usageHolds(bots: { userId: string; sessionId: string }[]) {
  const spent = await spentAgents(bots.map((bot) => bot.sessionId))

  return Promise.all(
    bots.map(
      async ({ userId, sessionId }) =>
        usageHeld((await listPendingUserMessages(userId, sessionId))[0]) ??
        (spent.has(sessionId) ? {} : undefined),
    ),
  )
}

/** Each Bot's runtime, its owner's list read once per owner. */
export async function botRuntimes(
  teamId: string,
  bots: ({ userId: string; runtimeId?: string } & Pick<AgentConversation, 'claudeCodePreview'>)[],
  list = listRuntimeInstances,
): Promise<(BotRuntime | null)[]> {
  const byOwner = new Map<string, Promise<RuntimeInstance[]>>()
  const instancesOf = (userId: string) => {
    const read = byOwner.get(userId) ?? list(teamId, userId)

    byOwner.set(userId, read)

    return read
  }

  return Promise.all(
    bots.map(async ({ userId, runtimeId, claudeCodePreview }) => {
      if (!runtimeId) return null
      const instance = (await instancesOf(userId)).find((entry) => entry.id === runtimeId)

      // Only what a computer reported: asking a cloud runtime would probe it on every poll.
      if (instance?.kind !== 'local') return { ...(instance ? { instance } : {}) }

      const { model } = storedPick(liveAttachment({ claudeCodePreview }) ?? undefined)

      return {
        instance,
        quota: await fetchRuntimeQuota(instance),
        ...(model ? { model } : {}),
      }
    }),
  )
}
