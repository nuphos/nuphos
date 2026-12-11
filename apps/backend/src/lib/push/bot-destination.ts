import type { PushConversation } from './notification-identity'

// A Task nests under the Bot that started it, and may be several Tasks deep.
const MAX_DEPTH = 8

const isBotChat = (c: { kind?: string; avatar?: string | null }) =>
  c.kind !== 'channel' && c.avatar != null

/** The Bot whose 1:1 chat a notification for this conversation opens: the
 *  conversation when it is a Bot, otherwise the nearest Bot above a Task.
 *  Null for anything else, which opens the conversation itself. */
export async function botDestination(
  sessionId: string,
  conversation: PushConversation,
  lookup: (sessionId: string) => Promise<PushConversation | null>,
): Promise<string | null> {
  if (conversation.kind === 'channel') return null
  if (isBotChat(conversation)) return sessionId
  const seen = new Set([sessionId])
  let parentId = conversation.parentSessionId

  for (let depth = 0; parentId && !seen.has(parentId) && depth < MAX_DEPTH; depth++) {
    seen.add(parentId)
    const parent = await lookup(parentId)

    if (!parent) return null
    if (isBotChat(parent)) return parentId
    parentId = parent.parentSessionId
  }

  return null
}
