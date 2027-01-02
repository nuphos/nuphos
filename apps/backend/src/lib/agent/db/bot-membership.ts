import { AppError } from '@/lib/errors'

import { isBotChat, withdrawQuestionsAbout } from './archive'
import { closeGuestSpan, guestOf, ownerAbsent } from './bot-guests'
import { pushArchiveLog } from './archive-log'
import { agentConversations } from './shared'

import type { AgentConversation } from './shared'

/** A chat holds people and Bots: a Task speaks through the Bot above it. */
export async function assertBot(agentSessionId: string) {
  const bot = await agentConversations().findOne(
    { sessionId: agentSessionId, kind: { $ne: 'channel' }, avatar: { $exists: true } },
    { projection: { userId: 1 } },
  )

  if (!bot) throw new AppError(409, 'not_a_bot', 'Only a Bot can be in a chat, not a Task')

  return bot.userId
}

/**
 * Adding a session leaves it as it was, and only a Bot is added. Never to a
 * Slack channel's record (#3702): its one Bot is set by its owner's choice alone.
 */
/** Brings a Bot into a chat; `addedBy` someone not its owner makes it a guest there. */
export async function addChannelAgent(
  channelId: string,
  agentSessionId: string,
  addedBy?: string,
): Promise<AgentConversation | null> {
  const ownerId = await assertBot(agentSessionId)
  const guest = addedBy !== undefined && addedBy !== ownerId
  const chat = { sessionId: channelId, kind: 'channel' as const, external: { $exists: false } }

  const record = await agentConversations().findOne(chat)

  if (guest || (record && ownerAbsent(record, ownerId))) {
    // Joining a chat without its owner opens the span they may read; a Bot already in keeps it.
    const joined = await agentConversations().findOneAndUpdate(
      { ...chat, agentSessionIds: { $ne: agentSessionId } },
      {
        $addToSet: {
          agentSessionIds: agentSessionId,
          ...(guest ? { guestAgentIds: agentSessionId } : {}),
        },
        $push: { guestSpans: { agentSessionId, from: new Date() } },
      },
      { returnDocument: 'after' },
    )

    if (joined) return joined
  }

  return agentConversations().findOneAndUpdate(
    chat,
    {
      $addToSet: {
        agentSessionIds: agentSessionId,
        ...(guest ? { guestAgentIds: agentSessionId } : {}),
      },
    },
    { returnDocument: 'after' },
  )
}

export async function removeChannelAgent(
  channelId: string,
  agentSessionId: string,
): Promise<AgentConversation | null> {
  await closeGuestSpan(channelId, agentSessionId)

  return await agentConversations().findOneAndUpdate(
    { sessionId: channelId, kind: 'channel' },
    { $pull: { agentSessionIds: agentSessionId, guestAgentIds: agentSessionId } },
    { returnDocument: 'after' },
  )
}

/**
 * Only its owner changes whether a Bot is public; false when it is not their Bot.
 * Made private, it leaves the group chats teammates brought it into without its
 * owner, and returns them so the caller can tell a running turn. Their direct
 * chats keep it, silent there. Its owner can still read what was posted in
 * either while it was there.
 */
export async function setBotPublic(
  sessionId: string,
  userId: string,
  teamId: string,
  value: boolean,
) {
  const result = await agentConversations().updateOne(
    { sessionId, userId, teamId, kind: { $ne: 'channel' }, avatar: { $exists: true } },
    value ? { $set: { public: true } } : { $unset: { public: '' } },
  )

  if (!result.matchedCount) return false
  const left: AgentConversation[] = []

  if (!value) {
    const chats = await agentConversations()
      .find({
        teamId,
        kind: 'channel',
        group: true,
        agentSessionIds: sessionId,
        guestAgentIds: sessionId,
      })
      .toArray()

    for (const chat of chats.filter((one) => guestOf(one, sessionId, userId))) {
      await leaveChat(chat, sessionId)
      left.push(chat)
    }
  }

  return left
}

/** Takes an agent out of one chat it is in. */
async function leaveChat(chat: AgentConversation, agentSessionId: string) {
  await closeGuestSpan(chat.sessionId, agentSessionId)
  await agentConversations().updateOne(
    { sessionId: chat.sessionId },
    {
      $pull: { agentSessionIds: agentSessionId, guestAgentIds: agentSessionId },
      // A lead that left leads no more.
      ...(chat.leadAgentSessionId === agentSessionId ? { $unset: { leadAgentSessionId: '' } } : {}),
    },
  )
}

/** Who speaks in a chat for this agent: itself as a Bot, else the Bot above it, the same owner's. */
export async function speakingBot(self: AgentConversation): Promise<AgentConversation> {
  const above = self.parentSessionId
    ? await agentConversations().findOne({ sessionId: self.parentSessionId })
    : null
  const bot = self.avatar ? self : above

  if (!bot?.avatar || bot.userId !== self.userId || bot.kind === 'channel')
    throw new Error('Only a Bot can be in a chat, and no Bot is above this Task to join for it.')

  return bot
}

/**
 * A Bot made a Task again leaves every group chat. Its 1:1 chats are archived
 * with it still in them, so making it a Bot again brings back the latest.
 */
export async function leaveChats(agentSessionId: string, userId: string) {
  const chats = await agentConversations()
    .find({ kind: 'channel', agentSessionIds: agentSessionId })
    .toArray()
  const own = chats.filter(isBotChat).map((chat) => chat.sessionId)

  await agentConversations().updateMany(
    { sessionId: { $in: own }, archivedAt: { $exists: false } },
    {
      $set: { archivedAt: new Date() },
      $push: pushArchiveLog(true, { source: 'bot_left', userId }, agentSessionId),
    },
  )
  for (const chat of chats.filter(isBotChat))
    await withdrawQuestionsAbout(chat.userId, [chat.sessionId])
  for (const chat of chats.filter((one) => !own.includes(one.sessionId)))
    await leaveChat(chat, agentSessionId)
}
