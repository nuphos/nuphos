import { agentConversations } from './db/shared'

import type { MessageMetadata } from './message-metadata'

/**
 * An agent's message stores the name it posted under; readers see the name it
 * has now, so a renamed Bot is one name everywhere. The stored one stays only
 * for an agent that no longer exists. A post a Task wrote in its Bot's name
 * reads as the Bot's own: current clients take `sender.id` as the poster, but
 * released ones take `sourceSessionId`, so it is returned as the Bot's id too.
 */
export async function withCurrentAgentNames<T extends { metadata?: MessageMetadata }>(
  messages: T[],
  teamId: string | undefined,
): Promise<T[]> {
  const agentId = (message: T) =>
    message.metadata?.sender.type === 'agent' ? message.metadata.sender.id : undefined
  const ids = [...new Set(messages.flatMap((message) => agentId(message) ?? []))]

  if (ids.length === 0) return messages
  // Without a team there is no scope to look an agent up in.
  const agents = teamId
    ? await agentConversations()
        .find({ sessionId: { $in: ids }, teamId })
        .project<{ sessionId: string; title?: string }>({ _id: 0, sessionId: 1, title: 1 })
        .toArray()
    : []
  const names = new Map(
    agents.flatMap((agent) => (agent.title ? [[agent.sessionId, agent.title]] : [])),
  )

  return messages.map((message) => {
    const id = agentId(message)
    const name = id && names.get(id)
    const writer = message.metadata?.sourceSessionId
    const viaTask = id && writer && writer !== id

    return (name || viaTask) && message.metadata
      ? {
          ...message,
          metadata: {
            ...message.metadata,
            sender: { ...message.metadata.sender, ...(name ? { displayName: name } : {}) },
            ...(viaTask ? { sourceSessionId: id } : {}),
          },
        }
      : message
  })
}
