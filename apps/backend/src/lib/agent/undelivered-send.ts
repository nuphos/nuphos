// A person's send that will not run is never just gone: it stays in its
// conversation, followed by why, for everyone who reads it.
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import { logError, logEvent } from '@/lib/observability'

import { channelIdOf } from './channel-wake'
import { noteReplyFailed } from './reply-failed'
import { appendConversationMessages, getConversationBySessionId } from './db'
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
        metadata: systemSender({ kind: 'nuphos' }, 'Nuphos'),
      },
    ],
  }).catch((error: unknown) => {
    logError('agent.chat.undelivered_store_failed', error, {
      session_id: data.targetSessionId,
      message_id: message.id,
    })
  })
}

const RESTORE_POLL_MS = 500
const RESTORE_POLLS = 120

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
  const read = () => session.client.getSessionExecutionState(session.openabSessionId)
  let snapshot = await read()

  // A restore reports `active` with or without a turn under it, so only what follows it tells.
  for (let polls = 0; polls < RESTORE_POLLS && snapshot.phase === 'configuring'; polls++) {
    await sleep(RESTORE_POLL_MS)
    snapshot = await read()
  }
  const { state, phase, lastOutcome } = snapshot

  logEvent('info', 'agent.chat.lost_turn_checked', {
    session_id: data.targetSessionId,
    state,
    phase,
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
    if (await runtimeRestarted(data)) await sayTurnCutOff(data, `This message ${LOST_TURN}`)
  } catch (error) {
    logError('agent.chat.lost_turn_check_failed', error, { session_id: data.targetSessionId })
  }
}

/** The line a conversation shows when a restart cut off its turn; failing to write it stops nothing else. */
async function sayTurnCutOff(
  data: { userId: string; teamId?: string; targetSessionId: string },
  text: string,
): Promise<void> {
  if (!data.teamId) return
  await appendConversationMessages({
    sessionId: data.targetSessionId,
    userId: data.userId,
    teamId: data.teamId,
    messages: [
      {
        id: randomUUID(),
        role: 'user',
        parts: [{ type: 'text', text }],
        metadata: systemSender({ kind: 'nuphos' }, 'Nuphos'),
      },
    ],
  }).catch((error: unknown) => {
    logError('agent.chat.lost_turn_note_failed', error, { session_id: data.targetSessionId })
  })
}

export const LOST_TURN =
  'was cut off: the runtime restarted or could not be reached again during that turn, which may have stopped partway or finished just before.'

// Notices Nuphos writes by itself. Others under `nuphos:` follow a person's act, such as an answered card.
const OWN_NOTICE = /^nuphos(:(thread-reminder|channel-reminder):.*|:fallback)?$/

/**
 * Archiving stops a conversation's work: when all that waits for one a person archived is Nuphos's
 * own notices, they are kept in its transcript and start no turn, so they never bring it back.
 */
export async function keptForArchived(
  data: { userId: string; teamId: string; targetSessionId: string },
  messages: readonly PendingUserMessage[],
): Promise<boolean> {
  const own = ({ source, metadata }: PendingUserMessage) =>
    source === 'agent.resource' && OWN_NOTICE.test(metadata?.sender.id ?? '')

  if (!messages.every(own)) return false
  const target = await getConversationBySessionId(data.targetSessionId)

  // One an agent or the idle sweep filed away still wakes, so it hears a hand-off failed.
  if (!target?.archivedAt || target.archiveLog?.at(-1)?.source !== 'user') return false
  await appendConversationMessages({
    sessionId: data.targetSessionId,
    userId: data.userId,
    teamId: data.teamId,
    messages: messages.map((message) => ({
      id: message.id,
      role: 'user',
      parts: [{ type: 'text', text: message.renderedText }],
      metadata: message.metadata,
    })),
  })

  return true
}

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
  // An answer whose turn a restart cut off was read: it stays answered (#5109), see requeuedAfter.
  if (message.answers && reason !== LOST_TURN)
    await reopenUndeliveredAnswer(data, message.answers, reason)
}

/**
 * Tells which of the messages a restart that cut off a turn the queue sends again, since a wake or
 * a Trigger's fire has nobody to tell (#5370). A wake whose chat has the answer it posted before
 * the restart is not among them (#5554), nor is a fire that already ran a tool, which sending
 * again would run a second time (#6001): that fire is dropped, and the owner hears of it once.
 * An answer it delivered was read and stays answered (#5109); the conversation says the cut
 * once, unless a person's send in the turn already does.
 */
export async function requeuedAfter(
  data: { userId: string; teamId?: string; targetSessionId: string },
  messages: readonly PendingUserMessage[],
  ranTools: boolean,
) {
  if (ranTools) await recordFiresDropped(messages)
  const again = (message: PendingUserMessage) =>
    channelIdOf(message) ?? (ranTools ? undefined : triggerIdOf(message))
  const kept = messages.filter((message) => !again(message))

  if (kept.some((m) => m.answers) && !kept.some((m) => m.chat))
    await sayTurnCutOff(data, `The turn your answer started ${LOST_TURN}`)

  return again
}
