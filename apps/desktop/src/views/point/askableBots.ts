import { botOfChannel } from '../../components/channels/botChats.ts'

import type { AgentConversation } from '../../api/agent-types.ts'

/** A Bot a question can go to: one the person reaches from Bots. */
export type AskableBot = { id: string; name: string; avatar?: string }

/**
 * The Bots in the person's Bots list, most recently active first: a Bot's own
 * row, or the 1:1 chat they have with it, whichever moved last.
 * `isBot` says whether a row is a Bot, with the face picked in this app.
 */
export function askableBots(
  rows: readonly AgentConversation[],
  isBot: (row: AgentConversation) => boolean,
): AskableBot[] {
  const bots = new Map<string, AskableBot & { at: number }>()
  const add = (id: string, name: string, avatar: string | undefined, lastActiveAt: string) => {
    const at = Date.parse(lastActiveAt) || 0
    const known = bots.get(id)

    bots.set(id, {
      id,
      name: known?.name || name,
      avatar: known?.avatar || avatar,
      at: Math.max(at, known?.at ?? 0),
    })
  }

  for (const row of rows) {
    if (row.kind === 'channel') {
      const botId = row.readOnly ? undefined : botOfChannel(row)
      const face = row.faces?.find((f) => f.id === botId)

      if (botId) add(botId, face?.name || row.title, face?.agent?.avatar, row.lastActiveAt)
    } else if (isBot(row)) {
      add(row.sessionId, row.title || row.firstMessage, row.avatar, row.lastActiveAt)
    }
  }

  return [...bots.values()]
    .filter((bot) => bot.name)
    .sort((a, b) => b.at - a.at)
    .map(({ at: _at, ...bot }) => bot)
}
