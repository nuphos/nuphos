import { isLegacyBotDm } from './db/bot-dm'
import { agentConversations } from './db/shared'

export type BotDmBackfill = {
  /** Unmarked chats of two Bots, group and Slack or Telegram chats left out. */
  scanned: number
  /** The ones no person ever spoke in: Bot DMs opened before the marker (#7234, #7440). */
  legacy: string[]
  /** Pairs with more than one chat among `legacy`; reading picks one and leaves the rest. */
  duplicatePairs: number
}

/**
 * Finds the Bot DMs opened before `botToBot` existed. Writes nothing: `markBotDms` does, and
 * it only ever adds the marker, so running either again changes nothing more.
 */
export async function findLegacyBotDms(): Promise<BotDmBackfill> {
  const chats = await agentConversations()
    .find({
      kind: 'channel',
      external: { $exists: false },
      group: { $ne: true },
      botToBot: { $ne: true },
      'agentSessionIds.1': { $exists: true },
    })
    .toArray()
  const legacy: string[] = []
  const pairs = new Map<string, number>()
  let scanned = 0

  for (const chat of chats) {
    if (chat.agentSessionIds?.length !== 2) continue
    scanned += 1
    if (!(await isLegacyBotDm(chat))) continue
    legacy.push(chat.sessionId)
    const pair = `${chat.teamId}:${[...chat.agentSessionIds].toSorted((a, b) => a.localeCompare(b)).join(':')}`

    pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
  }

  return {
    scanned,
    legacy,
    duplicatePairs: [...pairs.values()].filter((count) => count > 1).length,
  }
}

/** Marks these chats as Bot DMs; the ones already marked are not counted. */
export async function markBotDms(sessionIds: string[]): Promise<number> {
  const { modifiedCount } = await agentConversations().updateMany(
    { sessionId: { $in: sessionIds }, botToBot: { $ne: true } },
    { $set: { botToBot: true } },
  )

  return modifiedCount
}
