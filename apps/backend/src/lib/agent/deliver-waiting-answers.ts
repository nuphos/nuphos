// Every trigger that may let an agent run again calls deliverWaitingAnswers;
// whoever claims an answer delivers it. The answer leaves the list only once
// its turn took it, so a backend that stops mid-delivery loses nothing: the
// claim lapses and the next trigger delivers it again.
import { randomUUID } from 'node:crypto'

import { logError } from '@/lib/observability'

import { getConversationBySessionId } from './db'
import { clearReplyFailed } from './db/participants'
import { agentConversations } from './db/shared'
import { activeRunForSession } from './run-admission'
import { keepWaitingAnswer } from './waiting-answers'

/** How long a claimed answer is left to its deliverer before another trigger takes it over. */
const CLAIM_LEASE_MS = 5 * 60_000
/** Deliveries this process is still running, so it never takes over its own lease. */
const inFlight = new Set<string>()

/** What a restart does to the deliveries this process was running. */
export const forgetDeliveriesInFlight = () => inFlight.clear()

/**
 * Sends each waiting answer to the conversation's agent, now. Never throws. A lease or recheck
 * job (`claimedOnly`) only finishes a delivery that was cut short: an answer a failed turn
 * released is not its to send again, or an agent that never comes back is tried every lease.
 */
export async function deliverWaitingAnswers(sessionId: string, claimedOnly = false): Promise<void> {
  try {
    const conversation = await getConversationBySessionId(sessionId)

    if (!conversation?.teamId || !conversation.waitingAnswers?.length) return
    const { startConversationTurn } = await import('./conversation-turn')

    for (const {
      requestId,
      message,
      cause,
      resetsAt,
      renewUrl,
      deliveringAt: held,
    } of conversation.waitingAnswers) {
      const key = `${sessionId}:${requestId}`

      if (inFlight.has(key) || (claimedOnly && !held)) continue
      // A claim whose lease lapsed is still a delivery while a turn of this agent runs, on
      // any replica; only a stopped process leaves no run behind.
      if (held && (await activeRunForSession(conversation.userId, sessionId))) {
        // Nothing else fires when that run ends, so look again after another lease.
        const { enqueueAnswerDelivery } = await import('./thread-queue')

        await enqueueAnswerDelivery(
          sessionId,
          requestId,
          new Date(Date.now() + CLAIM_LEASE_MS).toISOString(),
          'recheck',
        ).catch((error: unknown) => {
          logError('agent.waiting_answer.schedule_failed', error, { session_id: sessionId })
        })
        continue
      }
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
      inFlight.add(key)
      // A delivery cut short is retried once its lease lapsed, even with no other trigger.
      const { enqueueAnswerDelivery } = await import('./thread-queue')

      await enqueueAnswerDelivery(
        sessionId,
        requestId,
        new Date(deliveringAt.getTime() + CLAIM_LEASE_MS).toISOString(),
        'lease',
      ).catch((error: unknown) => {
        logError('agent.waiting_answer.schedule_failed', error, { session_id: sessionId })
      })
      // A turn that fails again for its agent keeps the answer waiting once more.
      await startConversationTurn(
        {
          userId: conversation.userId,
          // Whoever answered, kept while it waited: the turn runs as them.
          ...(message.actorUserId ? { actorUserId: message.actorUserId } : {}),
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
        async ({ status, run }) => {
          const pull = () =>
            agentConversations()
              .updateOne({ sessionId }, { $pull: { waitingAnswers: { requestId, deliveringAt } } })
              .catch((error: unknown) => {
                logError('agent.waiting_answer.deliver_failed', error, { session_id: sessionId })
              })
          const done = () => {
            inFlight.delete(key)
          }

          // Queued, the message is durable now. Started, it is only in memory until the turn
          // has run (or failed: a failure that keeps the answer waiting released the claim, so
          // only a turn that reported it undelivered is pulled).
          if (status === 'queued') {
            done()
            await pull()
          } else
            void run
              .catch(() => {})
              .then(pull)
              .finally(done)
        },
        // Not taken by a turn at all: released for the next trigger.
        async () => {
          inFlight.delete(key)
          await keepWaitingAnswer(sessionId, message, cause, {
            resetsAt,
            renewUrl,
            claim: deliveringAt,
          })
        },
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
      if (teamId) {
        // Moved, it is no longer too long for its model: the record goes, and does not hold it back.
        await clearReplyFailed(channel.sessionId, agentSessionId)
        await wakeChannelAgents(
          { ...channel, teamId, agentSessionIds: [agentSessionId], timelineEvents: undefined },
          undefined,
        )
      }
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
