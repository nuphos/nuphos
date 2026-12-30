// Putting a turn's messages back on the session queue, for callers that must say what could not.
import { getConversationBySessionId } from './db'
import { requeueTurnQueue } from './session-released'
import { keepUnsaid } from './unsaid-messages'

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
    await reportLost(userId, sessionId, [...carried, own], teamId)
    throw lost
  })
}

/** Tells whoever sent them that these will not run, and keeps what that says nothing about. */
export async function reportLost(
  userId: string,
  sessionId: string,
  messages: readonly PendingUserMessage[],
  knownTeamId?: string,
): Promise<void> {
  if (messages.length === 0) return
  // Imported late: the turn graph imports this module.
  const { reportUndelivered } = await import('./conversation-turn')
  const teamId =
    knownTeamId ?? (await getConversationBySessionId(sessionId).catch(() => null))?.teamId
  const at = { userId, teamId, targetSessionId: sessionId }

  await reportUndelivered(at, messages, 'was not sent: it could not be kept waiting.')
  await keepUnsaid(at, messages)
}
