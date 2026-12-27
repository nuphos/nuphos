import { getTeamMembership } from '@/lib/identity'
import { logEvent } from '@/lib/observability'

import { getConversationBySessionId } from './db'
import { reopenInputRequest } from './db/pending-decision'
import { requeueTurnQueue } from './session-released'
import { teammateAnswerer } from './teammate-answerer'

import type { AgentConversation } from './db'
import type { PendingUserMessage } from './pending-message-types'

type Turn = { userId: string; teamId: string; targetSessionId: string }

/**
 * Whether a member may still reply in a conversation: they may have left the
 * team or lost access since they answered, while their answer waited.
 */
export async function mayStillReply(
  target: AgentConversation,
  userId: string,
  teamId: string,
): Promise<boolean> {
  const { canReplyIn } = await import('./devices/conversation-computer')
  const conversation = (await getConversationBySessionId(target.sessionId)) ?? target

  return (
    conversation.teamId === teamId &&
    Boolean(await getTeamMembership(userId, teamId)) &&
    (await canReplyIn(conversation, userId))
  )
}

/**
 * The messages this turn runs and the teammate it runs as, if any: a teammate's
 * answer never runs together with anyone else's messages, which go back to the
 * queue. When that teammate may no longer reply, nothing runs and their
 * question is open again, to be answered anew.
 */
export async function teammateTurn(
  data: Turn,
  target: AgentConversation,
  pending: PendingUserMessage[],
): Promise<{ pending: PendingUserMessage[]; answerer?: string }> {
  const answerer = pending[0] && teammateAnswerer(pending[0], data.userId)
  const later = pending.filter((message) => teammateAnswerer(message, data.userId) !== answerer)
  const mine = pending.filter((message) => !later.includes(message))

  if (later.length) await requeueTurnQueue(data.userId, data.targetSessionId, later)
  if (!answerer) return { pending: mine }
  if (await mayStillReply(target, answerer, data.teamId)) return { pending: mine, answerer }
  logEvent('warn', 'agent.decision.answerer_lost_access', {
    session_id: data.targetSessionId,
    actor_user_id: answerer,
    message_ids: mine.map((message) => message.id),
  })
  for (const message of mine)
    if (message.answers)
      await reopenInputRequest(data.targetSessionId, data.userId, message.answers)

  return { pending: [] }
}
