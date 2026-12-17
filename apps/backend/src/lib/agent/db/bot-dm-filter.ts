import type { AgentConversation } from './shared'
import type { Filter } from 'mongodb'

/**
 * The query for everything but a Bot DM, the same test as `isBotDm` run in the database. The
 * chats a person's lists and unread count are made of are never one: a Bot DM is the Bots' own.
 */
export const notBotDm: Filter<AgentConversation> = {
  $nor: [
    {
      botToBot: true,
      kind: 'channel',
      external: { $exists: false },
      group: { $ne: true },
      agentSessionIds: { $size: 2 },
      $expr: { $setIsSubset: [{ $ifNull: ['$participantIds', []] }, ['$userId']] },
    },
  ],
}
