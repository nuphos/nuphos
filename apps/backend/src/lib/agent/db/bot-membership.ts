import { AppError } from '@/lib/errors'

import { isBotChat, withdrawQuestionsAbout } from './archive'
import { pushArchiveLog } from './archive-log'
import { pushTimelineEvent } from './participants'
import { agentConversations } from './shared'

import type { AgentConversation } from './shared'

/** The line a fresh start leaves in the Bot's own session and in every chat it is in. */
export async function recordBotStartedFresh(
  bot: Pick<AgentConversation, 'sessionId' | 'title'>,
  actorId: string,
  at: Date,
) {
  await agentConversations().updateMany(
    { $or: [{ sessionId: bot.sessionId }, { kind: 'channel', agentSessionIds: bot.sessionId }] },
    {
      $push: pushTimelineEvent({
        kind: 'bot_started_fresh',
        at,
        actorId,
        agentId: bot.sessionId,
        agentName: bot.title,
      }),
    },
  )
}

/** A chat holds people and Bots: a Task speaks through the Bot above it. */
export async function assertBot(agentSessionId: string) {
  const bot = await agentConversations().findOne(
    { sessionId: agentSessionId, kind: { $ne: 'channel' }, avatar: { $exists: true } },
    { projection: { _id: 1 } },
  )

  if (!bot) throw new AppError(409, 'not_a_bot', 'Only a Bot can be in a chat, not a Task')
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
    await agentConversations().updateOne(
      { sessionId: chat.sessionId },
      {
        $pull: { agentSessionIds: agentSessionId },
        // A lead that left leads no more.
        ...(chat.leadAgentSessionId === agentSessionId
          ? { $unset: { leadAgentSessionId: '' } }
          : {}),
      },
    )
}
