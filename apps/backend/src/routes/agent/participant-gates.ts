import { getReadableConversation } from '@/lib/agent/db'
import { isParticipant } from '@/lib/agent/db/access'
import { AppError } from '@/lib/errors'

import { assertConversationWritable } from './team-scope'

/** Every change to who may be here is the owner's, so the gate is the owner gate. */
export async function requireOwnedConversation(sessionId: string, userId: string, teamId: string) {
  const conversation = await assertConversationWritable(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')

  return conversation
}

/** Inviting is the owner's, except in a group chat, where any member brings in their teammates. */
export async function requireInviter(sessionId: string, userId: string, teamId: string) {
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  return conversation?.kind === 'channel' && isParticipant(conversation, userId)
    ? conversation
    : requireOwnedConversation(sessionId, userId, teamId)
}
