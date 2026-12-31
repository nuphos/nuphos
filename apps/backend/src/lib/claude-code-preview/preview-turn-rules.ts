import { turnFullAccess } from '@/lib/agent/auto-mode/store'
import { buildApprovalRules } from '@/routes/agent/chat-system-messages'

type TurnMode = {
  sessionId?: string
  /** The conversation's owner. */
  userId?: string
  /** Who sent this turn, when not the owner. */
  actorUserId?: string
}

/**
 * The approval rules of the mode this turn runs in. They go with every turn's prompt: a running agent reads
 * its system prompt only once, and the mode can change between turns. A failed lookup keeps asking.
 */
export async function previewTurnRules(mode: TurnMode): Promise<string | undefined> {
  const { sessionId, userId, actorUserId = userId } = mode

  if (!sessionId || !userId || !actorUserId) return undefined
  const fullAccess = await turnFullAccess(sessionId, userId, actorUserId).catch(() => false)

  return buildApprovalRules(fullAccess)
}
