// An answer its agent could not run (out of usage, signed out, offline) is kept,
// not dropped: the question stays answered, and the answer reaches the agent
// once it can run, or the agent the conversation moves to. Delivery is in
// deliver-waiting-answers.ts.
import {
  claudeNotice,
  sanitizeUpstreamErrorText,
  subscriptionRenewUrl,
  turnFailureCause,
} from '@/lib/claude-code-preview/openab-acp-errors'
import { plainTurnFailure } from '@/lib/claude-code-preview/plain-failure'
import { logError } from '@/lib/observability'

import { agentConversations } from './db/shared'

import type { AgentConversation } from './db'
import type { InputRequest } from './db/pending-decision'
import type { PendingUserMessage } from './pending-message-types'
import type { TurnFailureCause } from '@/lib/claude-code-preview/openab-acp-errors'

export type WaitingAnswer = {
  requestId: string
  cause: Exclude<TurnFailureCause, 'other'>
  /** When an agent out of usage gets it back, when its reading says. */
  resetsAt?: string
  /** Where to renew, when a signed-in agent can no longer use its subscription. */
  renewUrl?: string
  at: Date
  /** Set while a trigger is delivering it; the entry leaves the list only once the turn took it. */
  deliveringAt?: Date
  message: PendingUserMessage & { answers: InputRequest }
}

export async function keepWaitingAnswer(
  sessionId: string,
  message: WaitingAnswer['message'],
  cause: WaitingAnswer['cause'],
  {
    resetsAt,
    renewUrl,
    claim,
  }: Pick<WaitingAnswer, 'resetsAt' | 'renewUrl'> & {
    /** The claim to release; without it, whichever claim holds the entry. */
    claim?: Date
  } = {},
): Promise<void> {
  const requestId = message.answers.id
  const entry: WaitingAnswer = {
    requestId,
    cause,
    ...(resetsAt ? { resetsAt } : {}),
    ...(renewUrl ? { renewUrl } : {}),
    at: new Date(),
    message,
  }

  // An entry still being delivered is released, with the cause that just failed it.
  const released = await agentConversations().updateOne(
    {
      sessionId,
      waitingAnswers: {
        $elemMatch: { requestId, deliveringAt: claim ?? { $exists: true } },
      },
    },
    {
      $set: {
        'waitingAnswers.$.cause': cause,
        'waitingAnswers.$.at': entry.at,
        ...(resetsAt ? { 'waitingAnswers.$.resetsAt': resetsAt } : {}),
        ...(renewUrl ? { 'waitingAnswers.$.renewUrl': renewUrl } : {}),
      },
      $unset: {
        'waitingAnswers.$.deliveringAt': '',
        ...(renewUrl ? {} : { 'waitingAnswers.$.renewUrl': '' }),
      },
    },
  )

  if (!released.modifiedCount)
    await agentConversations().updateOne(
      { sessionId, 'waitingAnswers.requestId': { $ne: requestId } },
      { $push: { waitingAnswers: entry } },
    )
  if (resetsAt) {
    const { enqueueAnswerDelivery } = await import('./thread-queue')

    await enqueueAnswerDelivery(sessionId, requestId, resetsAt).catch((error: unknown) => {
      logError('agent.waiting_answer.schedule_failed', error, { session_id: sessionId })
    })
  }
}

/**
 * After a failed turn: when its agent was the cause, the answers it carried
 * wait for that agent, with when its usage is back if it ran out. Returns the
 * messages still to report.
 */
export async function keepAnswersThatWait(
  target: AgentConversation,
  messages: PendingUserMessage[],
  error: unknown,
): Promise<PendingUserMessage[]> {
  const cause = turnFailureCause(error)
  const answers = cause === 'other' ? [] : messages.filter((message) => message.answers)

  if (cause === 'other' || !answers.length) return messages
  const { teamId, userId, runtimeId } = target
  const { usageResetsAt } = await import('@/lib/claude-code-preview/runtime-catalog')
  const resetsAt =
    cause === 'usage_limit' && teamId && runtimeId
      ? await usageResetsAt(teamId, userId, runtimeId).catch(() => undefined)
      : undefined
  const renewUrl = cause === 'auth' ? subscriptionRenewUrl(error) : undefined

  for (const message of answers)
    await keepWaitingAnswer(target.sessionId, { ...message, answers: message.answers! }, cause, {
      resetsAt,
      renewUrl,
    })

  return messages.filter((message) => !answers.includes(message))
}

/** Why a turn failed, on one line: a plain sentence when the user can act on it, else the agent's words. */
export const failureLine = (error: unknown) =>
  sanitizeUpstreamErrorText(
    plainTurnFailure(error) ??
      claudeNotice(error) ??
      (error instanceof Error ? error.message : String(error)),
  ).replace(/\s+/g, ' ')

/** A signed-in agent that can no longer use its subscription says where to renew it. */
const signedOutWhy = (renewUrl?: string) =>
  renewUrl ? `can't use its subscription; renew at ${renewUrl}` : 'signed out'

/** The line a client shows under the question: answered, and what it waits for. */
export function waitingNote(
  waiting: Pick<WaitingAnswer, 'cause' | 'resetsAt' | 'renewUrl'>,
  agent: string,
) {
  const until = waiting.resetsAt
    ? ` until ${new Date(waiting.resetsAt).toISOString().slice(11, 16)} UTC`
    : ''
  const why =
    waiting.cause === 'usage_limit'
      ? `out of usage${until}`
      : waiting.cause === 'auth'
        ? signedOutWhy(waiting.renewUrl)
        : 'offline'

  return `Answered · waiting for ${agent} (${why})`
}

/**
 * The line each answered card shows, for the answers still waiting. One being
 * delivered waits for nothing: its turn has it (deliver-waiting-answers.ts).
 */
export function waitingNotes(waitingAnswers: unknown, runtimeLabel: unknown) {
  const agent = (typeof runtimeLabel === 'string' && runtimeLabel) || 'the agent'

  return (Array.isArray(waitingAnswers) ? (waitingAnswers as WaitingAnswer[]) : [])
    .filter((waiting) => !waiting.deliveringAt)
    .map((waiting) => ({ requestId: waiting.requestId, note: waitingNote(waiting, agent) }))
}
