// Putting a turn's messages back on the session queue, for callers that must say what could not.
import { getConversationBySessionId } from './db'
import { requeueTurnQueue } from './session-released'
import { sayTurnCutOff } from './undelivered-send'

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
 * The same for an MCP call on a busy session, whose own prompt no queued message speaks for:
 * a caller that did not wait reads of it with nuphos_check.
 */
export async function requeueAsk(
  userId: string,
  teamId: string,
  sessionId: string,
  carried: PendingUserMessage[],
  own: PendingUserMessage,
): Promise<void> {
  const [first, ...rest] = [...carried, own]
  const at = { userId, teamId, targetSessionId: sessionId }

  await requeueTurnQueue(userId, sessionId, rest, first).catch(async (lost: unknown) => {
    await reportLost(userId, sessionId, carried)
    await sayTurnCutOff(at, 'The last request was not sent: it could not be kept waiting.')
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
}
