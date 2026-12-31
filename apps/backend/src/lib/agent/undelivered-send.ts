// A person's send that will not run is never just gone: it stays in its
// conversation, followed by why, for everyone who reads it.
import { randomUUID } from 'node:crypto'

import { logError, logEvent } from '@/lib/observability'

import { channelIdOf } from './channel-wake'
import { appendConversationMessages, getConversationBySessionId } from './db'
import { reopenInputRequest } from './db/pending-decision'
import { FAILED_UNSEEN, FINISHED_UNSEEN, LOST_TURN, NEVER_DELIVERED, lostTurn } from './lost-turn'
import { systemSender } from './message-metadata'
import { noteReplyFailed } from './reply-failed'
import { requeueTurnQueue } from './session-released'
import { recordFiresDropped, triggerIdOf } from './trigger-missed-runs'
import { keepUnsaid, transcriptLine } from './unsaid-messages'

import type { InputRequest } from './db/pending-decision'
import type { LostPrompt } from './lost-turn'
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
 * A person's turn in the app that its runtime's restart cut off: the message is sent again when
 * the agent never received it, and otherwise the conversation says what became of it.
 */
export async function noteLostTurn(data: {
  userId: string
  teamId: string
  targetSessionId: string
  lost?: LostPrompt
}): Promise<void> {
  try {
    const reason = await lostTurn(data)

    if (!reason) return
    if (reason === NEVER_DELIVERED && (await data.lost?.putBack())) return
    await sayTurnCutOff(data, `This message ${reason}`)
  } catch (error) {
    logError('agent.chat.lost_turn_check_failed', error, { session_id: data.targetSessionId })
  }
}

/** The line a conversation shows when its turn's reply was lost; failing to write it stops nothing else. */
export async function sayTurnCutOff(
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

// The reasons given for a turn the runtime took, whose answers were therefore read.
const AFTER_THE_TURN = new Set([LOST_TURN, FINISHED_UNSEEN, FAILED_UNSEEN])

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

  // One an agent filed away still wakes, so it hears a hand-off failed.
  if (!target?.archivedAt || target.archiveLog?.at(-1)?.source !== 'user') return false
  await appendConversationMessages({
    sessionId: data.targetSessionId,
    userId: data.userId,
    teamId: data.teamId,
    messages: messages.map(transcriptLine),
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
  /** The queue stopped waiting for the turn's usage limit. */
  gaveUp = false,
): Promise<void> {
  const channelId = channelIdOf(message)

  if (channelId) {
    logEvent('warn', 'agent.channel.wake_undelivered', {
      channel_id: channelId,
      session_id: data.targetSessionId,
      message_id: message.id,
      reason,
    })
    await noteReplyFailed(
      channelId,
      data.targetSessionId,
      error ?? new Error(reason),
      undefined,
      gaveUp,
    )
  }
  if (message.chat) await keepUndeliveredSend(data, message, `This message ${reason}`)
  // An answer whose turn was cut off was read: it stays answered (#5109), see noteUnsentTurn.
  if (message.answers && !AFTER_THE_TURN.has(reason))
    await reopenUndeliveredAnswer(data, message.answers, reason)
}

/**
 * Tells which of the messages a restart that cut off a turn the queue sends again, since a wake or
 * a Trigger's fire has nobody to tell (#5370). A wake whose chat has the answer it posted before
 * the restart is not among them (#5554), nor is a fire that already ran a tool, which sending
 * again would run a second time (#6001): that fire is dropped, and the owner hears of it once.
 */
export async function requeuedAfter(
  data: { userId: string; teamId?: string; targetSessionId: string },
  messages: readonly PendingUserMessage[],
  ranTools: boolean,
) {
  if (ranTools) await recordFiresDropped(messages)
  const again = (message: PendingUserMessage) =>
    channelIdOf(message) ?? (ranTools ? undefined : triggerIdOf(message))

  await noteUnsentTurn(
    data,
    messages.filter((message) => !again(message)),
    LOST_TURN,
  )

  return again
}

/**
 * The conversation says once what became of a turn that no person's send speaks for: one an
 * answer started, which was read and stays answered (#5109), or a Trigger's fire whose reply
 * or failure never arrived.
 */
async function noteUnsentTurn(
  data: { userId: string; teamId?: string; targetSessionId: string },
  messages: readonly PendingUserMessage[],
  reason: string,
): Promise<void> {
  if (messages.some((m) => m.chat)) return
  const started = messages.some((m) => m.answers)
    ? 'your answer'
    : reason !== LOST_TURN && messages.some(triggerIdOf) && 'a Trigger'

  if (started) await sayTurnCutOff(data, `The turn ${started} started ${reason}`)
}

/** A catch for a put-back: keeps what could not go back, then raises the failure. */
export const keepingUnsaid =
  (data: Parameters<typeof keepUnsaid>[0], messages: readonly PendingUserMessage[]) =>
  async (lost: unknown): Promise<never> => {
    await keepUnsaid(data, messages)
    throw lost
  }

/**
 * Settles the messages of a turn whose reply never arrived, and returns those to report as
 * undelivered. A turn the runtime lost sends some again (see requeuedAfter). One with an
 * outcome ran, so nothing in it is; a finished wake or fire has no sender to tell.
 */
export async function settleLostTurn(
  data: { userId: string; teamId?: string; targetSessionId: string },
  messages: PendingUserMessage[],
  turn: {
    reason: string
    ranTools: boolean
    lost?: LostPrompt
    unmarkRead?: (cutOff?: PendingUserMessage[]) => Promise<PendingUserMessage[]>
  },
): Promise<PendingUserMessage[]> {
  if (turn.reason === NEVER_DELIVERED) {
    // Nothing ran and no answer was read, so all of it waits again.
    const waiting = (await turn.unmarkRead?.(messages)) ?? messages
    const [first, ...others] = waiting

    // What the turn drained from the queue into the same prompt waits again too.
    await turn.lost?.putBack()

    // What cannot go back is reported like the rest.
    return requeueTurnQueue(data.userId, data.targetSessionId, others, first).then(
      () => [],
      async () => {
        await keepUnsaid(data, waiting)

        return waiting
      },
    )
  }
  if (turn.reason !== LOST_TURN) {
    await noteUnsentTurn(data, messages, turn.reason)

    return turn.reason === FINISHED_UNSEEN
      ? messages.filter((m) => !channelIdOf(m) && !triggerIdOf(m))
      : messages
  }
  const again = await requeuedAfter(data, messages, turn.ranTools)
  const [head, ...rest] = ((await turn.unmarkRead?.(messages)) ?? messages).filter(again)

  // What could not go back is reported like the rest.
  const kept = await requeueTurnQueue(data.userId, data.targetSessionId, rest, head).then(
    () => true,
    () => false,
  )

  // An answer in it was read: requeuedAfter said the cut, and it stays answered (#5109).
  return messages.filter((m) => !kept || !again(m))
}
