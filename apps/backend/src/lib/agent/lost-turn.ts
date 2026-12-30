// What became of a turn whose runtime connection dropped.
import { setTimeout as sleep } from 'node:timers/promises'

import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import { logError, logEvent } from '@/lib/observability'

import { remindUnanswered } from './channel-unanswered'
import { conversationStoppedSince } from './db'

import type { AgentConversation } from './db'
import type { PendingUserMessage } from './pending-messages'
import type { StartTurn } from './thread-unreported'

export const LOST_TURN =
  'was cut off: the runtime restarted or could not be reached again during that turn, which may have stopped partway or finished just before.'
export const FINISHED_UNSEEN =
  'lost its connection to the runtime, which is no longer running it, so its reply may not be shown here. It was not sent again.'
export const FAILED_UNSEEN =
  'lost its connection to the runtime, which reports that its last turn failed. It was not sent again.'

export const NEVER_DELIVERED = 'was not sent: the runtime restarted before the agent received it.'

/** A prompt whose connection dropped, and how its messages wait again if it never ran. */
export type LostPrompt = {
  id: string
  sentAt: Date
  /** True when that leaves nothing to tell its sender. */
  putBack: () => Promise<boolean>
}

const RESTORE_POLL_MS = 500
const RESTORE_POLLS = 120

/**
 * A turn whose runtime connection dropped is left to the runtime, which keeps
 * running it through a network blip and reports back as usual. The runtime
 * clears `lastOutcome` when it takes a prompt and sets it when the prompt ends,
 * so a runtime back on the air that is not running the turn and has no outcome
 * restarted under it (an OOMKill, an update): the turn is gone. One with an
 * outcome ended before the connection was back, so its reply never arrived.
 * Returns what to say about the turn, or nothing while it may still report back.
 */
export async function lostTurn(data: {
  teamId?: string
  targetSessionId: string
  lost?: Pick<LostPrompt, 'id' | 'sentAt'>
}): Promise<string | undefined> {
  const session = sessionsByConversation.get(`${data.teamId}:${data.targetSessionId}`)

  if (!session?.reattached) return
  // A reattach that gave up lost the turn as surely as a restart (#5543).
  const back = await session.reattached.catch(() => 'gave up' as const)

  if (back === 'gave up') return LOST_TURN
  // False means superseded or shutting down; only a session back on the air says anything.
  if (!back) return
  // The runtime gives this up once, then never hands it to the agent. No answer, or an older
  // runtime, leaves the prompt as taken.
  if (
    data.lost &&
    (await session.client.reclaimPrompt(session.openabSessionId, data.lost.id).catch(() => false))
  ) {
    // One stopped while the runtime was away stays unsent, with nothing to tell.
    const stopped = await conversationStoppedSince(data.targetSessionId, data.lost.sentAt).catch(
      (error: unknown) => {
        logError('agent.chat.stop_record_unread', error, { session_id: data.targetSessionId })
      },
    )

    // Not knowing whether it was stopped, say it was cut off rather than send it.
    if (stopped === undefined) return LOST_TURN

    return stopped ? undefined : NEVER_DELIVERED
  }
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

  if (state !== 'idle' && state !== 'dormant' && state !== 'interrupted') return
  if (!lastOutcome) return LOST_TURN
  const { error, result } = lastOutcome as { error?: unknown; result?: { stopReason?: string } }

  if (error) return FAILED_UNSEEN
  // Someone stopped it, so there is nothing to tell them.
  if (result?.stopReason !== 'cancelled') return FINISHED_UNSEEN
}

/**
 * A chat is answered only by a post, so a finished turn whose reply never arrived
 * gets the usual unanswered check. A thread's sender is told instead.
 */
export async function remindAfterLoss(
  reason: string,
  agent: AgentConversation,
  messages: readonly PendingUserMessage[],
  start: StartTurn,
): Promise<void> {
  if (reason !== FINISHED_UNSEEN) return
  const woke = messages.filter((m) => m.source !== 'agent.thread')

  await remindUnanswered(agent, woke, 'stop', start)
}
