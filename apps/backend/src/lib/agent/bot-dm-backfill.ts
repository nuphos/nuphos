import { isBotDmShape, isLegacyBotDm } from './db/bot-dm'
import { agentConversations } from './db/shared'

import type { AgentConversation } from './db/shared'

const BATCH = 500

export type BotDmBackfill = {
  /** Unmarked chats of two Bots, group and Slack or Telegram chats left out. */
  scanned: number
  /** The ones no person ever spoke in: Bot DMs opened before the marker (#7234, #7440). */
  legacy: string[]
  /** Pairs with more than one chat among `legacy`; reading picks one and leaves the rest. */
  duplicatePairs: number
}

/**
 * Finds the Bot DMs opened before `botToBot` existed, a batch of chats at a time. Writes
 * nothing: `markBotDms` does, and it only ever adds the marker, so running either again
 * changes nothing more.
 */
export async function findLegacyBotDms(): Promise<BotDmBackfill> {
  const legacy: string[] = []
  const pairs = new Map<string, number>()
  let scanned = 0
  let after: unknown

  for (;;) {
    const chats: AgentConversation[] = await agentConversations()
      .find({
        kind: 'channel',
        external: { $exists: false },
        group: { $ne: true },
        botToBot: { $ne: true },
        'agentSessionIds.1': { $exists: true },
        ...(after === undefined ? {} : { _id: { $gt: after } }),
      } as never)
      .sort({ _id: 1 })
      .limit(BATCH)
      .toArray()

    for (const chat of chats) {
      if (!isBotDmShape(chat)) continue
      scanned += 1
      if (!(await isLegacyBotDm(chat))) continue
      legacy.push(chat.sessionId)
      const pair = `${chat.teamId}:${[...chat.agentSessionIds!].toSorted((a, b) => a.localeCompare(b)).join(':')}`

      pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
    }
    if (chats.length < BATCH) break
    after = chats.at(-1)!._id
  }

  return {
    scanned,
    legacy,
    duplicatePairs: [...pairs.values()].filter((count) => count > 1).length,
  }
}

/**
 * Marks these chats as Bot DMs, a batch at a time, each only if it still is one: a person may
 * have spoken in it, or joined, since it was found. Returns how many it marked.
 */
export async function markBotDms(sessionIds: string[]): Promise<number> {
  let marked = 0

  for (let from = 0; from < sessionIds.length; from += BATCH) {
    const chats = await agentConversations()
      .find({ sessionId: { $in: sessionIds.slice(from, from + BATCH) }, botToBot: { $ne: true } })
      .toArray()
    const current: string[] = []

    for (const chat of chats) if (await isLegacyBotDm(chat)) current.push(chat.sessionId)
    if (current.length === 0) continue
    marked += (
      await agentConversations().updateMany(
        { sessionId: { $in: current }, botToBot: { $ne: true } },
        { $set: { botToBot: true } },
      )
    ).modifiedCount
  }

  return marked
}
