import { botOfChannel } from '../components/channels/botChats.ts'

import type { AgentConversation } from '../api/agent-types.ts'

/** A Bot a panel's question can go to: one the person reaches from Bots. */
export type AskableBot = { id: string; name: string; avatar?: string }

/** Past this many Bots the submenu gets a search box. */
export const ASK_BOT_SEARCH_MIN = 8

const storageKey = (dashboardId: string) => `nuphos.dashboardAskBot.${dashboardId}`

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

/**
 * What the panel menu offers above "Ask in a task": the remembered Bot as
 * "Ask <Bot>", and the rest in "Ask a Bot ▸". With one Bot there is nothing to
 * choose, so it is named directly; a remembered Bot no longer listed is not.
 */
export function askBotMenu(
  bots: readonly AskableBot[],
  rememberedId: string | null,
): { direct: AskableBot | null; choices: AskableBot[] } {
  if (bots.length === 1) return { direct: bots[0], choices: [] }

  return {
    direct: bots.find((bot) => bot.id === rememberedId) ?? null,
    choices: [...bots],
  }
}

/** The Bots whose name has every word of `query`, in their order. */
export function searchBots(bots: readonly AskableBot[], query: string): AskableBot[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)

  return bots.filter((bot) => {
    const name = bot.name.toLocaleLowerCase()

    return words.every((word) => name.includes(word))
  })
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/** The Bot last asked from this dashboard on this computer, if any. */
export function readAskBot(dashboardId: string, storage = defaultStorage()): string | null {
  try {
    return storage?.getItem(storageKey(dashboardId)) || null
  } catch {
    return null
  }
}

export function rememberAskBot(dashboardId: string, botId: string, storage = defaultStorage()) {
  try {
    storage?.setItem(storageKey(dashboardId), botId)
  } catch {
    // Quota or blocked storage: the menu just offers the choice again.
  }
}
