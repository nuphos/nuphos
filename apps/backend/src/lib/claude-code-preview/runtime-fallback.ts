import { randomUUID } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { startConversationTurn } from '@/lib/agent/conversation-turn'
import { agentConversations, getConversationBySessionId } from '@/lib/agent/db'
import { pushTimelineEvent } from '@/lib/agent/db/participants'
import { conversationModel } from '@/lib/agent/db/shared'
import { systemSender } from '@/lib/agent/message-metadata'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { teamRuntimeFallbacks } from '@/models'

import { resolveConversationChatRuntime } from './conversation-chat-route'
import { moveConversationRuntime } from './conversation-runtime-move'
import { turnFailureCause } from './openab-acp-errors'
import { userSetupFailure } from './plain-failure'
import { listRuntimeInstances, listRuntimeQuotas } from './runtime-catalog'
import { runtimeProvider } from './runtime-provider'
import { windowsFor } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota'
import type { AgentConversation } from '@/lib/agent/db'
import type { RuntimeFallbackReason } from '@/lib/agent/db/timeline-events'

const LOW_PERCENT_LEFT = 10

/** A window this close to its reset is not worth leaving the agent for. */
export const RESET_GRACE_MS = 30 * 60_000
/** An agent a turn failed on is not tried again for this long, so a fallback never loops. */
const FAILED_FOR_MS = 60 * 60_000
/** The move is refused for the conversation, not the destination: trying others is pointless. */
const CONVERSATION_REFUSALS = new Set([
  'conversation_busy',
  'conversation_read_only',
  'runtime_moving',
  'runtime_move_conflict',
  'runtime_coordination_unavailable',
  'runtime_environment_mismatch',
])

type Conversation = AgentConversation & { teamId: string; runtimeId: string }

/** The turn failed because of the agent: out of usage, signed out, unreachable, or not serving its model. */
export function runtimeFailed(error: unknown): boolean {
  return turnFailureCause(error) !== 'other' || userSetupFailure(error) === 'model_unavailable'
}

/**
 * Where a turn sent by `actorId` may run, among the agents they may use. Only the owner
 * runs on their own computers; anyone may run on a team agent or a computer Nuphos made for the
 * team. A teammate's shared computer is never chosen without a person choosing it.
 */
export function usableBy(instance: RuntimeInstance, conversation: Conversation, actorId: string) {
  if (instance.kind !== 'local') return true

  return (
    !instance.local?.shared && (actorId === conversation.userId || Boolean(instance.local?.box))
  )
}

/** A Box asleep is woken by the turn; moving away would strand its files. */
async function onBox(conversation: Conversation): Promise<boolean> {
  const instances = await listRuntimeInstances(conversation.teamId, conversation.userId)

  return Boolean(instances.find((entry) => entry.id === conversation.runtimeId)?.local?.box)
}

/** Some window `model` draws on has under 10% left and does not reset within 30 minutes. */
export function lowOnUsage(
  quota: RuntimeQuota | undefined,
  now = Date.now(),
  model?: string,
): boolean {
  if (!quota?.available) return false

  return windowsFor(quota, model).some(
    (window) =>
      100 - window.usedPercent < LOW_PERCENT_LEFT &&
      !(window.resetsAt && Date.parse(window.resetsAt) - now < RESET_GRACE_MS),
  )
}

/** The model the conversation keeps on `agent`: a move to another provider drops it. */
export function modelOn(conversation: Conversation, agent?: RuntimeInstance): string | undefined {
  if (agent?.provider !== runtimeProvider(conversation.agentRuntime)) return undefined

  return conversationModel(conversation)
}

/** The agents a turn failed on within the last hour. */
function recentlyFailed(conversation: AgentConversation, now = Date.now()): string[] {
  const failed = conversation.runtimeFallback

  return failed && now - failed.at.getTime() < FAILED_FOR_MS ? failed.failed : []
}

/** The agents after the conversation's own, each the fallback of the one before, until one repeats. */
export async function fallbackList(conversation: Conversation): Promise<string[]> {
  const docs = await teamRuntimeFallbacks()
    .find({ teamId: new ObjectId(conversation.teamId) })
    .toArray()
  const next = new Map(docs.map((doc) => [doc.runtimeId, doc.fallbackRuntimeId]))
  const list = [conversation.runtimeId]

  for (let id = next.get(conversation.runtimeId); id && !list.includes(id); id = next.get(id))
    list.push(id)

  return list.slice(1)
}

export function placed(conversation: AgentConversation | null): conversation is Conversation {
  return Boolean(conversation?.teamId && conversation.runtimeId)
}

/**
 * Moves the conversation to the first agent in its fallback list that
 * is usable: not the current one, not low on usage, not failed within the hour,
 * and accepted by the move itself (enabled, online, ready). Returns the moved
 * conversation, or null when nothing was moved. When the turn cannot run where
 * it is, a stop is recorded with each agent's reason.
 */
async function fallBack(
  conversation: Conversation,
  list: string[],
  reason: RuntimeFallbackReason,
  options: { actorId: string; claimed: boolean },
): Promise<AgentConversation | null> {
  const { teamId, userId, runtimeId } = conversation
  const instances = await listRuntimeInstances(teamId, options.actorId)
  const listed = list.flatMap((id) =>
    instances.filter(
      (instance) => instance.id === id && usableBy(instance, conversation, options.actorId),
    ),
  )
  const quotas = await listRuntimeQuotas(listed)
  const failed = recentlyFailed(conversation)
  const skipped: { label: string; reason: string }[] = []

  for (const id of list) {
    const instance = listed.find((candidate) => candidate.id === id)

    // Removed, or not one this turn's sender may run on: passed over without naming it.
    if (id === runtimeId || !instance) continue
    if (failed.includes(id)) skipped.push({ label: instance.label, reason: 'failed recently' })
    else if (
      lowOnUsage(
        quotas.find((quota) => quota.runtimeId === id),
        Date.now(),
        modelOn(conversation, instance),
      )
    )
      skipped.push({ label: instance.label, reason: 'low on usage' })
    else {
      try {
        await moveConversationRuntime(conversation, id, userId, {
          reason,
          claimed: options.claimed,
        })

        return await getConversationBySessionId(conversation.sessionId)
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        if (CONVERSATION_REFUSALS.has(error.code)) return null
        skipped.push({ label: instance.label, reason: error.message })
      }
    }
  }
  if (reason !== 'quota')
    await agentConversations().updateOne(
      { sessionId: conversation.sessionId },
      {
        $push: pushTimelineEvent({
          kind: 'runtime_fallback_stopped',
          at: new Date(),
          actorId: userId,
          skipped,
        }),
      },
    )

  return null
}

/**
 * Before a turn: moves a conversation whose agent is unreachable or low on
 * usage down its fallback list. `actorId` sends the turn; `claimed`
 * says the caller holds the session's run claim. Never throws; a failed
 * fallback leaves it where it is.
 */
export async function fallBackBeforeTurn<T extends AgentConversation | null>(
  conversation: T,
  actorId: string,
  claimed = false,
): Promise<T | AgentConversation> {
  if (!placed(conversation)) return conversation
  try {
    const list = await fallbackList(conversation)

    if (!list.length) return conversation
    const reason = await beforeTurnReason(conversation)

    return (
      (reason && (await fallBack(conversation, list, reason, { actorId, claimed }))) || conversation
    )
  } catch (error) {
    logError('agent.runtime_fallback.error', error, { session_id: conversation.sessionId })

    return conversation
  }
}

/** fallBackBeforeTurn for a claimed session; true when the conversation moved. */
export const movedToFallback = async (conversation: AgentConversation, actorId: string) =>
  (await fallBackBeforeTurn(conversation, actorId, true)).runtimeId !== conversation.runtimeId

async function beforeTurnReason(conversation: Conversation): Promise<RuntimeFallbackReason | null> {
  const current = (await listRuntimeInstances(conversation.teamId, conversation.userId)).filter(
    (instance) => instance.id === conversation.runtimeId,
  )

  try {
    await resolveConversationChatRuntime(conversation.teamId, conversation, {
      userId: conversation.userId,
    })
  } catch (error) {
    // Any other refusal is the turn's to report when it resolves its runtime.
    return runtimeFailed(error) && !current[0]?.local?.box ? 'offline' : null
  }
  const [quota] = await listRuntimeQuotas(current)

  return lowOnUsage(quota, Date.now(), modelOn(conversation, current[0])) ? 'quota' : null
}

/**
 * After a turn failed because of its agent: records the failure and moves the
 * conversation down the list, so the next attempt runs elsewhere. Called while
 * the failed run still holds the session's claim. Never throws.
 */
export async function fallBackAfterFailure(
  sessionId: string,
  error: unknown,
  actorId: string,
): Promise<void> {
  if (!runtimeFailed(error)) return
  try {
    const conversation = await getConversationBySessionId(sessionId)

    if (!placed(conversation)) return
    const list = await fallbackList(conversation)

    const cause = turnFailureCause(error)
    // The runtime itself refused the turn (offline, signed out), not the provider.
    const unreachable = error instanceof AppError && (cause === 'offline' || cause === 'auth')

    if (!list.length || (unreachable && (await onBox(conversation)))) return
    const runtimeFallback = {
      failed: [...new Set([...recentlyFailed(conversation), conversation.runtimeId])],
      at: new Date(),
    }

    await agentConversations().updateOne({ sessionId }, { $set: { runtimeFallback } })
    const moved = await fallBack({ ...conversation, runtimeFallback }, list, 'failure', {
      actorId,
      claimed: true,
    })

    // The owner's interrupted turn goes on by itself on the agent it moved to. It runs as
    // the owner, so a teammate's failed turn is left for them to send again.
    if (moved && actorId === conversation.userId) continueOn(conversation, moved)
  } catch (fallbackError) {
    logError('agent.runtime_fallback.error', fallbackError, { session_id: sessionId })
  }
}

/** Queues the next turn behind the failed run, which still holds the session. */
function continueOn(conversation: Conversation, moved: AgentConversation): void {
  const { userId, teamId, sessionId } = conversation

  startConversationTurn(
    {
      userId,
      teamId,
      targetSessionId: sessionId,
      messageId: randomUUID(),
      locale: conversation.metadata?.locale ?? 'en-US',
    },
    moved,
    'The agent this conversation ran on stopped before finishing, so it moved to you. Check what was already done, then continue the task from where it stopped.',
    'agent.resource',
    systemSender({ kind: 'nuphos', subkind: 'fallback' }, 'Nuphos'),
  )
    .then(({ run }) => run)
    .catch((error: unknown) => {
      logError('agent.runtime_fallback.continue_failed', error, { session_id: sessionId })
    })
}
