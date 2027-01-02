import { MongoServerError } from 'mongodb'

import { db, withTransaction } from '@/lib/db'

import { agentConversations } from './shared'

import type { AgentConversation } from './shared'
import type { ClientSession } from 'mongodb'

/**
 * One document per owner. A move increments it inside its transaction, so of two moves
 * of one owner's conversations the later one always sees what the earlier one did.
 */
const moveLocks = () =>
  db().collection<{ _id: string; revision: number }>('agent_conversation_move_locks')

/** Runs `body`, reads and writes passed the session, as the owner's only move. */
export async function asOnlyMove<T>(
  userId: string,
  body: (session: ClientSession) => Promise<T>,
): Promise<T> {
  let result!: T

  try {
    // Created outside the transaction: concurrent first upserts would otherwise abort it.
    await moveLocks().updateOne(
      { _id: userId },
      { $setOnInsert: { revision: 0 } },
      { upsert: true },
    )
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11_000)) throw error
  }
  await withTransaction(async (session) => {
    await moveLocks().updateOne({ _id: userId }, { $inc: { revision: 1 } }, { session })
    result = await body(session)
  })

  return result
}

// The parent must be the same owner's conversation in the same team, and must
// not sit below this one: the sidebars drop every row of a loop.
export async function isValidParent(
  { sessionId, userId, teamId }: Pick<AgentConversation, 'sessionId' | 'userId' | 'teamId'>,
  parentSessionId: string,
  session: ClientSession,
): Promise<boolean> {
  const projection = { sessionId: 1, parentSessionId: 1, teamId: 1 }
  let next = await agentConversations().findOne(
    { sessionId: parentSessionId, userId },
    { projection, session },
  )

  if (!teamId || next?.teamId !== teamId) return false
  const seen = new Set([sessionId])

  while (next) {
    if (seen.has(next.sessionId)) return false
    seen.add(next.sessionId)
    next = next.parentSessionId
      ? await agentConversations().findOne(
          { sessionId: next.parentSessionId },
          { projection, session },
        )
      : null
  }

  return true
}
