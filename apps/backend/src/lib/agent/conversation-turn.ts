import { randomUUID } from 'node:crypto'

import { outOfUsageUntilReset, refusedForNow } from '@/lib/claude-code-preview/runtime-refusal'
import { AppError } from '@/lib/errors'
import { cutUnsealed, sealedFor } from '@/lib/identity/encryption'
import { logError } from '@/lib/observability'
import { persistedMessageToUiMessage } from '@/routes/mcp/transcript'

import { channelIdOf, remindUnanswered, withChannelPosts } from './channel-wake'
import { agentMessages, getConversationBySessionId } from './db'
import { clearReplyFailed } from './db/participants'
import { systemSender } from './message-metadata'
import { usageTriesSpent, waitsForUsage } from './pending-message-types'
import { buildPendingUserMessage, hasPendingUserMessage, speaksInOf } from './pending-messages'
import { requeueTurnQueue } from './session-released'
import { noteReplyFailed, usageResetsAtOf } from './reply-failed'
import { teammateTurn } from './teammate-answer-turn'
import { recordFailedFires } from './trigger-failed-runs'
import { recordFiresRan, triggerIdOf } from './trigger-missed-runs'
import { liveTriggerMessages } from './trigger-pending'
import { readTurnHistory } from './turn-history'
import { reconnecting, undeliveredLead } from './turn-offline'
import { isHumanWake, turnRunner } from './turn-runner'
import { lostTurn, remindAfterLoss } from './lost-turn'
import { keepingUnsaid, keepUndelivered, keptForArchived, settleLostTurn } from './undelivered-send'
import { keepUnrunAsks } from './unsaid-messages'
import { failureLine, keepAnswersThatWait } from './waiting-answers'

import type { ConversationTurn, DeliveredTo, TurnArgs } from './conversation-turn-types'
import type { AgentConversation } from './db'
import type { LostPrompt } from './lost-turn'
import type { PendingUserMessage } from './pending-messages'
import type { UIMessage } from 'ai'

/** Shared durable delivery path for agent messages and authenticated resource events. */
export async function executeConversationTurn(...args: TurnArgs): Promise<void> {
  await startConversationTurn(...args).then(({ run }) => run)
}

/**
 * Hands the message to the target: 'started' when it took the run (`run` settles with the
 * turn's finish reason), 'queued' when it waits behind the turns ahead of it. Waiting
 * messages run together in one turn, whoever sent them; an app send still runs alone.
 */
export async function startConversationTurn(
  ...[data, target, renderedText, source, metadata]: TurnArgs
): Promise<{ status: 'started' | 'queued'; run: Promise<string | undefined> }> {
  // Also the answer for a redelivery already accepted, not only for a busy target.
  const queued = { status: 'queued' as const, run: Promise.resolve(undefined) }

  // A stalled queue delivery may have reached an active turn before its ACK.
  if (await hasPendingUserMessage(data.userId, data.targetSessionId, data.messageId)) return queued

  if (
    await agentMessages().findOne(
      { sessionId: data.targetSessionId, userId: data.userId, messageId: data.messageId },
      { projection: { _id: 1 } },
    )
  )
    return queued
  const message = {
    ...buildPendingUserMessage({
      renderedText,
      metadata,
      source,
      actorUserId: (source === 'agent.resource' ? data.actorUserId : undefined) ?? data.userId,
    }),
    id: data.messageId,
    ...(data.answers ? { answers: data.answers } : {}),
    ...(data.speaksIn ? { speaksIn: data.speaksIn } : {}),
  }
  const claim = await turnRunner.claimAgentRunOrEnqueue({
    userId: data.userId,
    sessionId: data.targetSessionId,
    message,
  })

  if (claim.mode === 'dropped')
    throw new AppError(429, 'conversation_queue_unavailable', 'Thread message could not be queued.')
  if (claim.mode === 'queued') return queued

  const run = async (): Promise<string | undefined> => {
    try {
      // A recovered queue already contains this delivery; never append it twice.
      return await runTurn(data, target, source, claim.carried.length ? claim.carried : [message])
    } finally {
      claim.release()
    }
  }

  return { status: 'started', run: run() }
}

/**
 * Runs a turn for messages delivered to a conversation, after its history. A
 * thread message it takes and cannot run is reported to its sender.
 */
export async function runTurn(
  data: DeliveredTo & Pick<ConversationTurn, 'trigger'>,
  target: AgentConversation,
  source: string,
  pending: PendingUserMessage[],
): Promise<string | undefined> {
  let taken = pending
  let started = false
  const lost: LostPrompt[] = []
  let unmarkRead: ((cutOff?: PendingUserMessage[]) => Promise<PendingUserMessage[]>) | undefined

  try {
    pending = await liveTriggerMessages(data.targetSessionId, pending)
    taken = pending
    if (pending.length === 0 || (await keptForArchived(data, pending))) return
    // A teammate's answer runs as that teammate, never together with anyone else's messages.
    const { answerer, pending: mine } = await teammateTurn(data, target, pending)

    pending = mine
    taken = pending
    if (pending.length === 0) return
    const actorUserId = answerer ?? data.userId
    const history = await readTurnHistory(data, pending, source)

    if (!history) throw new Error('Target conversation no longer exists.')
    const { messages: fresh, markRead } = await withChannelPosts(
      data.targetSessionId,
      data.userId,
      pending.filter((message) => !history.answered.has(message.id)),
    )
    const [head] = fresh

    taken = fresh
    if (!head) return
    unmarkRead = await markRead()
    const prior = history.messages
      .filter((message) => !fresh.some((entry) => entry.id === message.messageId))
      .map(persistedMessageToUiMessage)
      .filter((message): message is UIMessage => message !== null)

    started = true
    const outcome = await turnRunner
      .runAgentForTrigger({
        userId: actorUserId,
        ...(answerer ? { conversationOwnerUserId: data.userId, humanTurn: true } : {}),
        teamId: data.teamId,
        sessionId: data.targetSessionId,
        messages: [
          ...prior,
          ...fresh.map((message): UIMessage => ({
            id: message.id,
            role: 'user',
            metadata: message.metadata,
            parts: [{ type: 'text', text: message.renderedText }],
          })),
        ],
        firstMessage: target.firstMessage,
        source,
        ...(data.locale ? { locale: data.locale } : {}),
        // 'user' adds no Full Access default: a thread took its parent's mode at creation.
        origin: source === 'agent.resource' ? 'trigger' : 'user',
        // The channels this turn answers, where a question was answered too: they show it typing.
        channelIds: fresh.flatMap((m) => channelIdOf(m) ?? speaksInOf(m) ?? []),
        ...(fresh.every((message) => channelIdOf(message)) ? { channelWoken: true } : {}),
        ...(fresh.every((message) => triggerIdOf(message)) ? { triggerWoken: true } : {}),
        ...(!fresh.some(isHumanWake) ? { internalWoken: true } : {}),
        clientResendsRefusal: true,
        onPromptLost: (prompt) => lost.push(prompt),
        ...(waitsForUsage(fresh) ? { waitsOutUsage: true } : {}),
        ...(data.trigger ? { trigger: data.trigger } : {}),
      })
      .catch(async (error: unknown) => {
        // Requeue transient refusals after a delay. Another replica handles draining.
        const offline = reconnecting(error, head)
        const draining = error instanceof AppError && error.code === 'server_draining'
        const limited = waitsForUsage(fresh) && outOfUsageUntilReset(error)
        // Only an unbroken run of offline or unchecked tries counts; out of usage waits for its reset.
        const offlineSince = offline ? (head.offlineSince ?? new Date().toISOString()) : undefined
        const usage = limited && { until: await usageResetsAtOf(target).catch(() => undefined) }
        const [first, ...rest] = (await unmarkRead?.(fresh)) ?? fresh

        if (!offline && !draining && !limited && !refusedForNow(error)) throw error
        await requeueTurnQueue(data.userId, data.targetSessionId, rest, first, {
          usage,
          offlineSince,
        }).catch(keepingUnsaid(data, fresh))
        taken = []
        // A channel it is asked again in says why, once per post, however often it retries.
        if (limited)
          for (const id of new Set(rest.concat(first ?? []).flatMap((m) => channelIdOf(m) ?? [])))
            await noteReplyFailed(id, data.targetSessionId, error)

        return null
      })

    if (!outcome) return
    if (outcome.status === 'failed')
      throw new Error('Thread run failed; inspect the target conversation.')
    // It ran, so its couldn't-reply record no longer says how it is, whether or not it posted.
    if (!outcome.finishReason?.startsWith('connection-lost'))
      for (const id of new Set(fresh.flatMap((m) => channelIdOf(m) ?? [])))
        await clearReplyFailed(id, data.targetSessionId).catch(() => undefined)
    await recordFiresRan(fresh)
    await remindUnanswered(target, fresh, outcome.finishReason, startConversationTurn)
    if (outcome.finishReason?.startsWith('connection-lost'))
      void reportIfRestarted(target, data, fresh, unmarkRead, outcome.finishReason, lost[0])

    return outcome.finishReason
  } catch (error) {
    await unmarkRead?.()
    await reportUndelivered(
      data,
      await keepAnswersThatWait(target, taken, error),
      `${undeliveredLead(source, started, error)}: ${failureLine(error)}`,
      error,
    )
    await keepUnrunAsks(data, taken, failureLine(error))
    throw error
  }
}

async function reportIfRestarted(
  target: AgentConversation,
  data: DeliveredTo,
  messages: PendingUserMessage[],
  unmarkRead: ((cutOff?: PendingUserMessage[]) => Promise<PendingUserMessage[]>) | undefined,
  finishReason: string,
  lost?: LostPrompt,
): Promise<void> {
  try {
    const reason = await lostTurn({ ...data, lost })

    if (!reason) return
    const ranTools = finishReason !== 'connection-lost'
    const told = await settleLostTurn(data, messages, { reason, ranTools, unmarkRead, lost })

    await reportUndelivered(data, told, reason)
    await remindAfterLoss(reason, target, messages, startConversationTurn)
  } catch (error) {
    logError('agent.thread.lost_turn_check_failed', error, { session_id: data.targetSessionId })
  }
}

/**
 * The one rule for an accepted message: it runs as a turn of its target, or its sender is
 * told, once, that it did not. A thread message is answered in its sender's thread; a
 * person's send stays in the conversation, with the reason; a channel's wake notice is a
 * line in that channel; a Trigger's fire is recorded on the Trigger, with no sender to tell.
 */
export async function reportUndelivered(
  data: Omit<DeliveredTo, 'teamId'> & { teamId?: string },
  messages: readonly PendingUserMessage[],
  reason: string,
  error?: unknown,
): Promise<void> {
  await recordFailedFires(error, messages)
  for (const message of messages) {
    const senderId = message.metadata?.sourceSessionId

    await keepUndelivered(data, message, reason, error, messages.some(usageTriesSpent))
    // Only an agent's message is answered. The answer is Nuphos's own notice,
    // never an agent's, so it is never reported back: threads cannot ping-pong.
    if (message.source !== 'agent.thread' || !senderId) continue
    const failed = (error: unknown) => {
      logError('agent.thread.undelivered_report_failed', error, {
        session_id: data.targetSessionId,
        source_session_id: senderId,
        message_id: message.id,
      })
    }

    try {
      const sender = await getConversationBySessionId(senderId)

      // The same owner and team the delivery was authorized for. An archived one is restored, unless a person archived it.
      if (
        sender?.userId !== data.userId ||
        !sender.teamId ||
        (data.teamId && sender.teamId !== data.teamId)
      )
        continue
      const excerpt = sealedFor(data.targetSessionId, cutUnsealed(message.renderedText, 200))
      const notice = `Your message to thread ${data.targetSessionId} ${sealedFor(data.targetSessionId, reason)} It began: "${excerpt}". Check that thread before resending anything, since work may be partly done. If its agent is unavailable, move it to a running agent (update_task runtimeId) first.`
      // Not awaited: this turn still holds its own target, and the sender may be busy.
      const { run } = await startConversationTurn(
        {
          ...data,
          teamId: sender.teamId,
          targetSessionId: senderId,
          messageId: randomUUID(),
          locale: data.locale ?? 'en',
        },
        sender,
        notice,
        'agent.resource',
        systemSender(
          { kind: 'nuphos' },
          'Nuphos',
          `/teams/${sender.teamId}/agent/${data.targetSessionId}`,
        ),
      )

      run.catch(failed)
    } catch (error) {
      failed(error)
    }
  }
}
