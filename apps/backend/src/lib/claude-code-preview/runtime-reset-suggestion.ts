// Shadow mode of "use a subscription before it resets": records the fallback agent that would
// have been preferred and whether the owner then moved there. It never moves anything.
import { agentConversations } from '@/lib/agent/db/shared'
import { logError } from '@/lib/observability'
import { capture } from '@/lib/posthog'

import { listRuntimeInstances, listRuntimeQuotas } from './runtime-catalog'
import {
  fallbackList,
  lowOnUsage,
  modelOn,
  placed,
  RESET_GRACE_MS,
  usableBy,
} from './runtime-fallback'
import { windowsFor } from './runtime-quota-shape'

import type { RuntimeQuota } from './runtime-quota-shape'
import type { AgentConversation } from '@/lib/agent/db/shared'

const SOON_MS = 24 * 3_600_000
const MUCH_PERCENT_LEFT = 50
/** Windows long enough that what is left at their reset is lost; a 5-hour one always resets soon. */
const LONG_WINDOW = /week|month|billing|\d-day/iu

/** The next reset of the long windows `model` draws on, and the least any of them has left. */
function longUsage(quota: RuntimeQuota, model: string | undefined, now: number) {
  const windows = windowsFor(quota, model).filter((window) => LONG_WINDOW.test(window.label))
  const resets = windows.map((window) => Date.parse(window.resetsAt ?? '')).filter((at) => at > now)

  return {
    resetsAt: resets.length ? Math.min(...resets) : Number.POSITIVE_INFINITY,
    percentLeft: Math.min(...windows.map((window) => 100 - window.usedPercent)),
  }
}

/**
 * The fallback agent with much quota about to reset, sooner than the current one's. The
 * fallback list is what says these agents can stand in for each other.
 */
async function preferred(conversation: AgentConversation & { teamId: string; runtimeId: string }) {
  const { teamId, userId, runtimeId } = conversation
  const list = await fallbackList(conversation)

  if (!list.length) return
  const instances = await listRuntimeInstances(teamId, userId)
  const current = instances.find((instance) => instance.id === runtimeId)
  const others = instances.filter(
    (instance) => list.includes(instance.id) && usableBy(instance, conversation, userId),
  )

  if (!current || !others.length) return
  const [own, ...quotas] = await listRuntimeQuotas([current, ...others])

  if (!own?.available) return
  const now = Date.now()
  const ownReset = longUsage(own, modelOn(conversation, current), now).resetsAt
  const shared = new Set(own.sharesQuotaWith?.map((peer) => peer.runtimeId))

  return others
    .flatMap((instance, index) => {
      const quota = quotas[index]
      const model = modelOn(conversation, instance)

      if (!quota?.available || shared.has(instance.id) || lowOnUsage(quota, now, model)) return []
      const { resetsAt, percentLeft } = longUsage(quota, model, now)
      const wait = resetsAt - now
      const expiring = wait > RESET_GRACE_MS && wait <= SOON_MS && resetsAt < ownReset

      return expiring && percentLeft >= MUCH_PERCENT_LEFT
        ? [{ instance, from: current.provider, resetsAt, percentLeft }]
        : []
    })
    .toSorted((a, b) => a.resetsAt - b.resetsAt)[0]
}

/** To the hour: providers that report seconds-to-reset jitter between readings. */
const resetHour = (at: Date) =>
  `${new Date(Math.round(at.getTime() / 3_600_000) * 3_600_000).toISOString().slice(0, 13)}:00Z`

async function suggest(conversation: AgentConversation | null, userId: string): Promise<void> {
  // Only the owner can move it; one open suggestion per conversation.
  if (!placed(conversation) || conversation.userId !== userId) return
  if ((conversation.resetSuggestion?.until.getTime() ?? 0) > Date.now()) return
  const found = await preferred(conversation)

  if (!found) return
  const at = new Date()
  const until = new Date(found.resetsAt)
  // Not if it moved while this looked: the suggestion was for the agent it was on.
  const stored = await agentConversations().updateOne(
    {
      sessionId: conversation.sessionId,
      runtimeId: conversation.runtimeId,
      'resetSuggestion.until': { $not: { $gt: at } },
    },
    { $set: { resetSuggestion: { runtimeId: found.instance.id, at, until } } },
  )

  if (!stored.matchedCount) return
  capture('use_before_reset_suggested', {
    distinctId: userId,
    properties: {
      team_id: conversation.teamId,
      from_provider: found.from,
      to_provider: found.instance.provider,
      percent_left: found.percentLeft,
      resets_at: resetHour(until),
    },
  })
}

async function recordSwitch(conversation: AgentConversation, runtimeId: string): Promise<void> {
  const open = conversation.resetSuggestion

  if (!open || open.until.getTime() <= Date.now() || runtimeId === conversation.runtimeId) return
  const cleared = await agentConversations().updateOne(
    { sessionId: conversation.sessionId, 'resetSuggestion.at': open.at },
    { $unset: { resetSuggestion: '' } },
  )

  if (!cleared.matchedCount) return
  capture('use_before_reset_switched', {
    distinctId: conversation.userId,
    properties: {
      team_id: conversation.teamId,
      took_suggestion: runtimeId === open.runtimeId,
      resets_at: resetHour(open.until),
    },
  })
}

const report = (conversation: AgentConversation) => (error: unknown) => {
  logError('agent.runtime_reset_suggestion.error', error, { session_id: conversation.sessionId })
}

/** After a person's message: never waited for, so the turn is what it would be without it. */
export function noteResetSuggestion(conversation: AgentConversation | null, userId: string): void {
  if (conversation) void suggest(conversation, userId).catch(report(conversation))
}

/** After the owner moved `conversation` (as it was before the move) to `runtimeId`. */
export function noteResetSwitch(conversation: AgentConversation, runtimeId: string): void {
  void recordSwitch(conversation, runtimeId).catch(report(conversation))
}
