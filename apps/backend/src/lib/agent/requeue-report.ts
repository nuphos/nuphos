// Putting a turn's messages back on the session queue, for callers that must say what could not.
import { randomUUID } from 'node:crypto'

import { turnInterruptedPart } from '@/lib/claude-code-preview/preview-transcript'
import { logError } from '@/lib/observability'

import { channelIdOf } from './channel-wake'
import { appendConversationMessages, getConversationBySessionId } from './db'
import { systemSender } from './message-metadata'
import { requeueTurnQueue } from './session-released'
import { transcriptLine } from './undelivered-send'

import type { PendingUserMessage } from './pending-message-types'

/**
 * requeueTurnQueue for a caller with no failure of its own to raise: what cannot go back is
 * reported, so none is gone unsaid. A head that never left still waits, and a direct send's
 * sender gets the refusal itself. False when something could not go back.
 */
export async function requeueOrReport(
  userId: string,
  sessionId: string,
  carried: PendingUserMessage[],
  queued?: PendingUserMessage,
  held: Parameters<typeof requeueTurnQueue>[4] = {},
  direct = false,
): Promise<boolean> {
  try {
    await requeueTurnQueue(userId, sessionId, carried, queued, held)

    return true
  } catch {
    const head = queued && !held.waiting && !direct ? [queued] : []

    await reportLost(userId, sessionId, [...head, ...carried])

    return false
  }
}

/**
 * The same for an MCP call on a busy session, whose own prompt no queued message speaks for.
 * A caller that did not wait reads the latest reply with nuphos_check, so the failure is one.
 */
export async function requeueAsk(
  userId: string,
  teamId: string,
  sessionId: string,
  carried: PendingUserMessage[],
  own: PendingUserMessage,
): Promise<void> {
  const [first, ...rest] = [...carried, own]

  await requeueTurnQueue(userId, sessionId, rest, first).catch(async (lost: unknown) => {
    await reportLost(userId, sessionId, carried)
    const failed = turnInterruptedPart(`${own.id}:interrupted`, {
      reason: 'error',
      message: 'This request was not sent: it could not be kept waiting. Send it again.',
    })

    await keep({ userId, teamId, sessionId }, [
      transcriptLine(own),
      { id: `${own.id}-interrupted`, role: 'assistant', parts: [failed] },
    ])
    throw lost
  })
}

async function reportLost(
  userId: string,
  sessionId: string,
  messages: readonly PendingUserMessage[],
): Promise<void> {
  if (messages.length === 0) return
  // Imported late: the turn graph imports this module.
  const { reportUndelivered } = await import('./conversation-turn')
  const teamId = (await getConversationBySessionId(sessionId).catch(() => null))?.teamId
  const at = { userId, teamId, targetSessionId: sessionId }

  await reportUndelivered(at, messages, 'was not sent: it could not be kept waiting.')
  // The report says nothing here for a message that is no app send, answer or chat wake.
  const unsaid = messages.filter((m) => !m.chat && !m.answers && !channelIdOf(m))

  if (!teamId || unsaid.length === 0) return
  const what = unsaid.length === 1 ? 'message above was' : 'messages above were'

  await keep({ userId, teamId, sessionId }, [
    ...unsaid.map(transcriptLine),
    {
      id: randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text: `The ${what} not sent: ${unsaid.length === 1 ? 'it' : 'they'} could not be kept waiting.` }],
      metadata: systemSender({ kind: 'nuphos' }, 'Nuphos'),
    },
  ])
}

/** Failing to write the conversation stops nothing else. */
async function keep(
  at: { userId: string; teamId: string; sessionId: string },
  messages: Parameters<typeof appendConversationMessages>[0]['messages'],
): Promise<void> {
  await appendConversationMessages({ ...at, messages }).catch((error: unknown) => {
    logError('agent.chat.lost_message_store_failed', error, { session_id: at.sessionId })
  })
}
