import { randomUUID } from 'node:crypto'

import { upsertConversationShell } from './conversations'
import { conversationParticipantIds } from './participants'
import { agentConversations, agentMessages } from './shared'

import type { AgentConversation } from './shared'

type BotDmShape = Pick<
  AgentConversation,
  'kind' | 'external' | 'group' | 'agentSessionIds' | 'participantIds' | 'userId'
>

/**
 * A Bot DM is the chat of exactly two Bots: no group, no Slack or Telegram record, and no
 * person in it but the owner whose record it is (#7440). Membership decides it, so a chat a
 * person later adds someone to stops being one.
 */
export const isBotDmShape = (chat: BotDmShape) =>
  chat.kind === 'channel' &&
  !chat.external &&
  !chat.group &&
  chat.agentSessionIds?.length === 2 &&
  conversationParticipantIds(chat).length === 1

/** A Bot DM that was opened as one: the Bots' own chat, not a person's chat with two Bots. */
export const isBotDm = (chat: BotDmShape & Pick<AgentConversation, 'botToBot'>) =>
  Boolean(chat.botToBot) && isBotDmShape(chat)

/**
 * Whether the owner's own words are in the chat. A person's chat with two Bots has them; the
 * chat two Bots opened between themselves never does.
 */
export const personSpoke = async (chat: Pick<AgentConversation, 'sessionId' | 'userId'>) =>
  Boolean(
    await agentMessages().findOne(
      {
        sessionId: chat.sessionId,
        userId: chat.userId,
        role: 'user',
        // Any message without a sender, too, is a person's.
        $nor: [{ 'metadata.sender.type': 'agent' }, { 'metadata.sender.type': 'system' }],
      },
      { projection: { _id: 1 } },
    ),
  )

/** Whether an unmarked chat has the shape and the history of a Bot DM opened before the marker. */
export async function isLegacyBotDm(chat: AgentConversation) {
  return isBotDmShape(chat) && !(await personSpoke(chat))
}

/** The one Bot DM of this pair, whichever order the Bots are named: an open one first, then the oldest. */
export async function findBotDm(teamId: string, pair: [string, string]) {
  const chats = await agentConversations()
    .find({
      teamId,
      kind: 'channel',
      external: { $exists: false },
      group: { $ne: true },
      agentSessionIds: pair[0],
    })
    .toArray()
  const candidates = chats
    .filter((chat) => chat.agentSessionIds?.includes(pair[1]))
    .sort(
      (a, b) =>
        Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    )

  for (const chat of candidates)
    if (chat.botToBot ? isBotDmShape(chat) : await isLegacyBotDm(chat)) return chat

  return null
}

/** A record made for this pair, with no more than its Bots in it yet. */
const isOfPair = (chat: AgentConversation, teamId: string, pair: [string, string]) =>
  chat.teamId === teamId &&
  chat.kind === 'channel' &&
  !chat.external &&
  !chat.group &&
  (chat.agentSessionIds ?? []).every((id) => pair.includes(id)) &&
  conversationParticipantIds(chat).length === 1

/**
 * The Bot DM of two Bots: the one they already have, with its history, else a record for
 * them to be added to, so a pair never has two (#7440). A new record's id comes from the pair,
 * so two calls at once, from either Bot's owner, reach the same one. When a chat that has
 * grown since (a person or a third Bot joined) holds that id, the new one gets its own.
 * `ownerId` only owns a record made here.
 */
export async function openBotDm(
  teamId: string,
  ownerId: string,
  pair: [string, string],
  title: string,
): Promise<{ sessionId: string; created: boolean }> {
  const existing = await findBotDm(teamId, pair)

  if (existing) {
    // One opened before the marker is marked now, as the backfill would.
    if (!existing.botToBot)
      await agentConversations().updateOne(
        { sessionId: existing.sessionId },
        { $set: { botToBot: true } },
      )

    return { sessionId: existing.sessionId, created: false }
  }
  const derived = Bun.randomUUIDv5(
    `${teamId}:${[...pair].toSorted((a, b) => a.localeCompare(b)).join(':')}`,
    'url',
  )
  const held = () => agentConversations().findOne({ sessionId: derived })
  const taken = await held()

  if (taken && isOfPair(taken, teamId, pair)) return { sessionId: derived, created: true }
  const sessionId = taken ? randomUUID() : derived

  try {
    await upsertConversationShell({
      sessionId,
      userId: ownerId,
      teamId,
      title,
      firstMessage: '',
      kind: 'channel',
    })
  } catch (error) {
    // The other owner's call made it first; their record has the same id and another owner.
    const winner = sessionId === derived && (await held())

    if (!winner || !isOfPair(winner, teamId, pair)) throw error

    return { sessionId: derived, created: true }
  }
  await agentConversations().updateOne({ sessionId }, { $set: { botToBot: true, watcherIds: [] } })

  return { sessionId, created: true }
}
