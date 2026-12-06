// A person's send that will not run is never just gone: it stays in its
// conversation, followed by why, for everyone who reads it.
import { randomUUID } from 'node:crypto'

import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import { logError, logEvent } from '@/lib/observability'

import { channelIdOf } from './channel-wake'
import { noteReplyFailed } from './reply-failed'
import { appendConversationMessages } from './db'
import { reopenInputRequest } from './db/pending-decision'
import { systemSender } from './message-metadata'
import { recordFiresDropped, triggerIdOf } from './trigger-missed-runs'

import type { InputRequest } from './db/pending-decision'
import type { PendingUserMessage } from './pending-messages'

/** Stores a person's send that will not run, and why, where everyone in the conversation sees it. */
export async function keepUndeliveredSend(
  data: { userId: string; teamId?: string; targetSessionId: string },
  message: PendingUserMessage,
  notice: string,
): Promise<void> {
  if (!data.teamId || !message.chat) return
  await appendConversationMessages({
    sessionId: data.targetSessionId,
    userId: data.userId,
    teamId: data.teamId,
    messages: [
      {
        id: message.chat.message.id,
        role: 'user',
        parts: message.chat.message.parts,
        ...(message.metadata ? { metadata: message.metadata } : {}),
      },
      // Nuphos's notice, shown as its event line, never as the agent's reply.
      {
        id: `${message.id}-undelivered`,
        role: 'user',
        parts: [{ type: 'text', text: notice }],
        metadata: systemSender('nuphos', 'Nuphos'),
      },
    ],
  }).catch((error: unknown) => {
    logError('agent.chat.undelivered_store_failed', error, {
      session_id: data.targetSessionId,
      message_id: message.id,
    })
  })
}

const EARLIER_ANSWER = /^> Your earlier answer .*\n\n/

/**
 * A person's answer its agent never read is not kept as given: the question is
 * open again, in the conversation and the Inbox, and its body says why.
 */
export async function reopenUndeliveredAnswer(
  data: { userId: string; targetSessionId: string },
  request: InputRequest,
  reason: string,
): Promise<void> {
  await reopenInputRequest(data.targetSessionId, data.userId, {
    ...request,
    // Only the latest failure is said.
    body: `> Your earlier answer ${reason}\n\n${request.body?.replace(EARLIER_ANSWER, '') ?? ''}`,
    // The queue stores it as JSON.
    askedAt: new Date(request.askedAt),
  }).catch((error: unknown) => {
    logError('agent.decision.reopen_failed', error, { session_id: data.targetSessionId })
  })
}

/**
 * A turn whose runtime connection dropped is left to the runtime, which keeps
 * running it through a network blip and reports back as usual. The runtime
 * clears `lastOutcome` when it takes a prompt and sets it when the prompt ends,
 * so a runtime back on the air that is not running the turn and has no outcome
 * restarted under it (an OOMKill, an update): the turn is gone.
 */
export async function runtimeRestarted(data: {
  teamId?: string
  targetSessionId: string
}): Promise<boolean> {
  const session = sessionsByConversation.get(`${data.teamId}:${data.targetSessionId}`)

  if (!session?.reattached) return false
  // A reattach that gave up lost the turn as surely as a restart (#5543).
  const back = await session.reattached.catch(() => 'gave up' as const)

  if (back === 'gave up') return true
  // False means superseded or shutting down; only a session back on the air says anything.
  if (!back) return false
  const { state, lastOutcome } = await session.client.getSessionExecutionState(
    session.openabSessionId,
  )

  logEvent('info', 'agent.chat.lost_turn_checked', {
    session_id: data.targetSessionId,
    state,
    outcome: Boolean(lastOutcome),
  })

  return (state === 'idle' || state === 'dormant' || state === 'interrupted') && !lastOutcome
}

/** A person's turn in the app that its runtime's restart cut off: the conversation says so. */
export async function noteLostTurn(data: {
  userId: string
  teamId: string
  targetSessionId: string
}): Promise<void> {
  try {
    if (await runtimeRestarted(data)) await sayTurnCutOff(data)
  } catch (error) {
    logError('agent.chat.lost_turn_check_failed', error, { session_id: data.targetSessionId })
  }
}

/** The line a conversation shows when a restart cut off its turn. */
export async function sayTurnCutOff(data: {
  userId: string
  teamId?: string
  targetSessionId: string
}): Promise<void> {
  if (!data.teamId) return
  await appendConversationMessages({
    sessionId: data.targetSessionId,
    userId: data.userId,
    teamId: data.teamId,
    messages: [
      {
        id: randomUUID(),
        role: 'user',
        parts: [{ type: 'text', text: `This message ${LOST_TURN}` }],
        metadata: systemSender('nuphos', 'Nuphos'),
      },
    ],
  })
}

export const LOST_TURN =
  'was cut off: the runtime restarted or could not be reached again during that turn, which may have stopped partway or finished just before.'

/**
 * Keeps a message that will not run: a channel's wake notice as that channel's
 * couldn't-reply record, a person's send or answer in the conversation where
 * its people see it.
 */
export async function keepUndelivered(
  data: { userId: string; teamId?: string; targetSessionId: string },
  message: PendingUserMessage,
  reason: string,
  /** The failure, which decides whether a signed-out Bot's owner is told; none uses reason. */
  error?: unknown,
): Promise<void> {
  const channelId = channelIdOf(message)

  if (channelId) {
    logEvent('warn', 'agent.channel.wake_undelivered', {
      channel_id: channelId,
      session_id: data.targetSessionId,
      message_id: message.id,
      reason,
    })
    await noteReplyFailed(channelId, data.targetSessionId, error ?? new Error(reason))
  }
  if (message.chat) await keepUndeliveredSend(data, message, `This message ${reason}`)
  // An answer whose turn a restart cut off was read: it stays answered, and the cut is said (#5109).
  if (message.answers && reason === LOST_TURN) await sayTurnCutOff(data)
  else if (message.answers) await reopenUndeliveredAnswer(data, message.answers, reason)
}

/**
 * Tells which of the messages a restart that cut off a turn the queue sends again, since a wake or
 * a Trigger's fire has nobody to tell (#5370). A wake whose chat has the answer it posted before
 * the restart is not among them (#5554), nor is a fire that already ran a tool, which sending
 * again would run a second time (#6001): that fire is dropped, and the owner hears of it once.
 */
export async function requeuedAfter(messages: readonly PendingUserMessage[], ranTools: boolean) {
  if (ranTools) await recordFiresDropped(messages)

  return (message: PendingUserMessage) =>
    channelIdOf(message) ?? (ranTools ? undefined : triggerIdOf(message))
}
