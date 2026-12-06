// Every trigger that may let an agent run again calls deliverWaitingAnswers;
// whoever claims an answer delivers it. The answer leaves the list only once
// its turn took it, so a backend that stops mid-delivery loses nothing: the
// claim lapses and the next trigger delivers it again.
import { randomUUID } from 'node:crypto'

import { logError } from '@/lib/observability'

import { getConversationBySessionId } from './db'
import { agentConversations } from './db/shared'
import { keepWaitingAnswer } from './waiting-answers'

/** How long a claimed answer is left to its deliverer before another trigger takes it over. */
const CLAIM_LEASE_MS = 5 * 60_000

/** Sends each waiting answer to the conversation's agent, now. Never throws. */
export async function deliverWaitingAnswers(sessionId: string): Promise<void> {
  try {
    const conversation = await getConversationBySessionId(sessionId)

    if (!conversation?.teamId || !conversation.waitingAnswers?.length) return
    const { startConversationTurn } = await import('./conversation-turn')

    for (const { requestId, message, cause, resetsAt } of conversation.waitingAnswers) {
      const deliveringAt = new Date()
      const claimed = await agentConversations().updateOne(
        {
          sessionId,
          waitingAnswers: {
            $elemMatch: {
              requestId,
              $or: [
                { deliveringAt: { $exists: false } },
                { deliveringAt: { $lt: new Date(deliveringAt.getTime() - CLAIM_LEASE_MS) } },
              ],
            },
          },
        },
        { $set: { 'waitingAnswers.$.deliveringAt': deliveringAt } },
      )

      if (!claimed.modifiedCount) continue
      // A turn that fails again for its agent keeps the answer waiting once more.
      await startConversationTurn(
        {
          userId: conversation.userId,
          teamId: conversation.teamId,
          targetSessionId: sessionId,
          messageId: randomUUID(),
          locale: conversation.metadata?.locale ?? 'en-US',
          answers: message.answers,
        },
        conversation,
        message.renderedText,
        'agent.resource',
        message.metadata!,
      ).then(
        async ({ run }) => {
          run.catch(() => {})
          await agentConversations().updateOne(
            { sessionId },
            { $pull: { waitingAnswers: { requestId, deliveringAt } } },
          )
        },
        // Not taken by a turn at all: released for the next trigger.
        () => keepWaitingAnswer(sessionId, message, cause, resetsAt),
      )
    }
  } catch (error) {
    logError('agent.waiting_answer.deliver_failed', error, { session_id: sessionId })
  }
}

/**
 * For an agent its owner just moved: each chat still holding its
 * couldn't-reply record wakes it once. Never throws.
 */
export async function wakeWhereReplyFailed(agentSessionId: string): Promise<void> {
  try {
    const failed = { kind: 'agent_reply_failed', agentId: agentSessionId }
    const channels = await agentConversations()
      .find({
        kind: 'channel',
        agentSessionIds: agentSessionId,
        timelineEvents: { $elemMatch: failed },
      })
      .toArray()
    // Lazy so importing this does not pull in the channel graph.
    const { wakeChannelAgents } = await import('./channel-chat')

    for (const { teamId, ...channel } of channels)
      if (teamId)
        await wakeChannelAgents(
          { ...channel, teamId, agentSessionIds: [agentSessionId] },
          undefined,
        )
  } catch (error) {
    logError('agent.channel.wake_failed', error, { session_id: agentSessionId })
  }
}

/** The waiting answers of every conversation on these agents, now one of them is back. */
export async function deliverWaitingAnswersOn(filter: Record<string, unknown>): Promise<void> {
  try {
    const waiting = await agentConversations()
      .find({ ...filter, 'waitingAnswers.0': { $exists: true } }, { projection: { sessionId: 1 } })
      .limit(500)
      .toArray()

    for (const { sessionId } of waiting) await deliverWaitingAnswers(sessionId)
  } catch (error) {
    logError('agent.waiting_answer.deliver_failed', error, {})
  }
}

/** The agents on a computer (`local_<owner>_<device>…`). */
export function onDevice(userId: string, deviceId: string) {
  const runtimeId = `local_${userId}_${deviceId}`
  // A plain prefix, so the `runtimeId` index bounds the read to this computer.
  const prefix = runtimeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  return { $or: [{ runtimeId }, { runtimeId: { $regex: `^${prefix}_` } }] }
}
