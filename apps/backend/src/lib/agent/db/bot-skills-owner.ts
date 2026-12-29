import { isBot } from './read-state'
import { agentConversations } from './shared'

const projection = { sessionId: 1, parentSessionId: 1, kind: 1, avatar: 1 }

/**
 * The Bot whose own skills load in `sessionId`: the conversation itself when it is
 * a Bot, or the Bot that is its direct parent. Read from the database each time, so
 * a Task moved to another parent follows it. Both have to be `userId`'s in `teamId`;
 * a Task further down, or one under somebody else's Bot, has none.
 */
export async function botWithSkillsFor(
  sessionId: string,
  userId: string,
  teamId: string,
): Promise<string | null> {
  const mine = (id: string) =>
    agentConversations().findOne(
      { sessionId: id, userId, teamId, kind: { $ne: 'channel' } },
      { projection },
    )
  const conversation = await mine(sessionId)

  if (isBot(conversation)) return sessionId
  if (!conversation?.parentSessionId) return null
  const parent = await mine(conversation.parentSessionId)

  return isBot(parent) ? conversation.parentSessionId : null
}
