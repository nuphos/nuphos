import { isBotDmShape, isLegacyBotDm } from './db/bot-dm'
import { conversationParticipantIds } from './db/participants'
import { agentConversations, agentMessages } from './db/shared'

import type { AgentConversation } from './db/shared'

const BATCH = 500

export type BotDmBackfillOptions = {
  /**
   * Optional cutoff for misgrouped (`group: true`) candidates: only chats created before this
   * instant are considered, since `channel_create` stopped writing `group: true` on two-Bot chats
   * in #7473 (backend-v0.195.0). Omit on self-hosted instances that upgraded later.
   */
  before?: Date
}

export type BotDmBackfill = {
  /** Unmarked two-Bot chats scanned (excluding Slack or Telegram channels). */
  scanned: number
  /** Bot DMs opened before `botToBot`, including pre-#7473 chats mistakenly stored with `group: true`. */
  legacy: string[]
  /** How many of `legacy` were stored with `group: true` and will have `group` unset on apply. */
  misgrouped: number
  /** Pairs with more than one chat among `legacy`; reading picks one and leaves the rest. */
  duplicatePairs: number
}

/**
 * A pre-#7473 (or pre-#7047) Bot DM mistakenly stored with `group: true` by `channel_create`:
 * two Bots, only its owner as a human record holder, and no human-configured group attributes.
 */
const isMisgroupedBotDmShape = (chat: AgentConversation, before?: Date) =>
  chat.kind === 'channel' &&
  !chat.external &&
  chat.group === true &&
  (!before || chat.createdAt.getTime() < before.getTime()) &&
  chat.agentSessionIds?.length === 2 &&
  conversationParticipantIds(chat).length === 1 &&
  !chat.groupPhoto &&
  !chat.instructions &&
  !chat.leadAgentSessionId &&
  !chat.titleManuallySet &&
  (!chat.generalAccess || chat.generalAccess === 'none') &&
  !chat.timelineEvents?.some(
    (event) => event.kind === 'participant_invited' || event.kind === 'participant_removed',
  )

/**
 * Only agents ever spoke in the chat: at least one agent post and zero non-agent posts.
 * Rules out empty user-created group chats, human posts, unattributed legacy posts, and
 * trigger/system posts.
 */
const agentsOnlySpoke = async (chat: Pick<AgentConversation, 'sessionId' | 'userId'>) => {
  const scope = { sessionId: chat.sessionId, userId: chat.userId, role: 'user' as const }
  const [agentPost, otherPost] = await Promise.all([
    agentMessages().findOne(
      { ...scope, 'metadata.sender.type': 'agent' },
      { projection: { _id: 1 } },
    ),
    agentMessages().findOne(
      { ...scope, 'metadata.sender.type': { $ne: 'agent' } },
      { projection: { _id: 1 } },
    ),
  ])

  return Boolean(agentPost) && !otherPost
}

async function isBackfillableBotDm(chat: AgentConversation, before?: Date): Promise<boolean> {
  if (isBotDmShape(chat)) return isLegacyBotDm(chat)
  if (isMisgroupedBotDmShape(chat, before)) return agentsOnlySpoke(chat)

  return false
}

/**
 * Finds the Bot DMs opened before `botToBot` existed (including pre-#7473 chats written with
 * `group: true`), a batch of chats at a time. Writes nothing: `markBotDms` does, and running
 * either again changes nothing more.
 */
export async function findLegacyBotDms(options: BotDmBackfillOptions = {}): Promise<BotDmBackfill> {
  const { before } = options
  const legacy: string[] = []
  const pairs = new Map<string, number>()
  let scanned = 0
  let misgrouped = 0
  let after: unknown

  for (;;) {
    const chats: AgentConversation[] = await agentConversations()
      .find({
        kind: 'channel',
        external: { $exists: false },
        botToBot: { $ne: true },
        'agentSessionIds.1': { $exists: true },
        ...(after === undefined ? {} : { _id: { $gt: after } }),
      } as never)
      .sort({ _id: 1 })
      .limit(BATCH)
      .toArray()

    for (const chat of chats) {
      if (!isBotDmShape(chat) && !isMisgroupedBotDmShape(chat, before)) continue
      scanned += 1
      if (!(await isBackfillableBotDm(chat, before))) continue
      legacy.push(chat.sessionId)
      if (chat.group) misgrouped += 1
      const pair = `${chat.teamId}:${[...chat.agentSessionIds!].toSorted((a, b) => a.localeCompare(b)).join(':')}`

      pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
    }
    if (chats.length < BATCH) break
    after = chats.at(-1)!._id
  }

  return {
    scanned,
    legacy,
    misgrouped,
    duplicatePairs: [...pairs.values()].filter((count) => count > 1).length,
  }
}

/**
 * Marks these chats as Bot DMs, a batch at a time, each only if it still is one: a person may
 * have spoken in it, or joined, since it was found. Unsets any miswritten `group: true` flag so
 * repaired chats match the canonical Bot DM shape. Returns how many it marked.
 */
export async function markBotDms(
  sessionIds: string[],
  options: BotDmBackfillOptions = {},
): Promise<number> {
  const { before } = options
  let marked = 0

  for (let from = 0; from < sessionIds.length; from += BATCH) {
    const chats = await agentConversations()
      .find({ sessionId: { $in: sessionIds.slice(from, from + BATCH) }, botToBot: { $ne: true } })
      .toArray()

    for (const chat of chats) {
      if (!(await isBackfillableBotDm(chat, before))) continue
      // Repeat the membership guard on the write so a teammate or third Bot joining in the
      // window between check and write prevents unsetting `group`.
      marked += (
        await agentConversations().updateOne(
          {
            sessionId: chat.sessionId,
            botToBot: { $ne: true },
            'agentSessionIds.2': { $exists: false },
            $or: [
              { participantIds: { $exists: false } },
              { 'participantIds.0': { $exists: false } },
              { participantIds: chat.userId, 'participantIds.1': { $exists: false } },
            ],
          } as never,
          { $set: { botToBot: true }, $unset: { group: '' } },
        )
      ).modifiedCount
    }
  }

  return marked
}
