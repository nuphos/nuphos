// A chat between two Bots (#7440): out of the Chats list and the unread badge until a person joins.
import { botNamed, conversationOf, storeConversation, updateBot } from './bot-access-db.ts'
import { until } from './processes.ts'

import type { Scenario } from './ui.ts'

const title = 'E2E Bot DM'
const dmId = 'e2e-bot-dm'

export const botDmScenarios: Scenario[] = [
  {
    name: 'a chat between two Bots is not listed or counted until a person joins it',
    run: async (_page, stack) => {
      const bot = botNamed(stack, 'E2E Bot')
      const owner = bot && conversationOf(stack, bot.sessionId)

      if (!bot || !owner) throw new Error('The E2E Bot is not stored yet')
      const get = async <T>(path: string): Promise<T> => {
        const response = await fetch(`${stack.apiUrl}${path}`, {
          headers: { authorization: `Bearer ${stack.token}` },
        })

        if (!response.ok) throw new Error(`${path} answered ${String(response.status)}`)

        return (await response.json()) as T
      }
      const listed = async () =>
        (
          await get<{ conversations: { sessionId: string }[] }>(
            `/agent/conversations?teamId=${stack.teamId}&kind=channel&limit=200`,
          )
        ).conversations.some((row) => row.sessionId === dmId)
      const badge = async () =>
        (await get<{ count: number }>(`/agent/unread-count?teamId=${stack.teamId}`)).count
      const before = await badge()

      // As the Bots open it: two Bots, only the owner in it, with the owner still a watcher and a
      // message the owner has not read, the way a Phase 1 chat was stored.
      storeConversation(stack, dmId, {
        userId: owner.userId,
        teamId: owner.teamId,
        kind: 'channel',
        title,
        botToBot: true,
        agentSessionIds: [bot.sessionId, 'e2e-other-bot'],
        participantIds: [owner.userId],
        watcherIds: [owner.userId],
        activitySeq: 3,
        readSeq: 0,
      })
      try {
        if (await listed()) throw new Error('A chat between two Bots is listed in Chats')
        if ((await badge()) !== before) throw new Error('A chat between two Bots moved the badge')
        updateBot(stack, dmId, { $addToSet: { participantIds: 'e2e-teammate' } })
        await until('the chat to be listed once a person joins', listed)
        await until(
          'the badge to count the joined chat',
          async () => (await badge()) === before + 1,
        )
      } finally {
        storeConversation(stack, dmId, null)
      }
    },
  },
]
