import { postAsAgent, wakeChannelAgents } from '@/lib/agent/channel-chat'
import { agentConversations, agentMessages, getConversationBySessionId } from '@/lib/agent/db'
import { isChannel, postText, READ_PAGE } from '@/lib/agent/db/channels'
import { isLiveBotOf } from '@/lib/agent/db/read-state'
import { parseMessageMetadata } from '@/lib/agent/message-metadata'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'

import { assertSealedPost } from './channel-post-sealed'

import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

// A script holding a Bot's token is that Bot in the channels it has joined:
// it reads them and posts as the Bot, and can do nothing else (`cliTokenDenied`).

type BotContext = Context<{ Variables: AuthVariables }>

/**
 * A Bot token's Bot, and the channel in the path when that Bot is in it. The
 * token is its Bot and nothing more: archived, made a Task again, or with its
 * owner off the team, the Bot refuses it; any other channel reads as absent.
 */
async function botChannel(c: BotContext, botSessionId: string) {
  const bot = await getConversationBySessionId(botSessionId)

  if (
    !isLiveBotOf(bot, c.get('userId'), c.get('cliToken')?.teamId) ||
    !(await getTeamMembership(bot.userId, bot.teamId))
  )
    throw new AppError(403, 'bot_unavailable', 'This token’s Bot is archived or no longer a Bot')
  const channel = await getConversationBySessionId(c.req.param('sessionId') ?? '')

  if (
    !channel ||
    !isChannel(channel) ||
    channel.teamId !== bot.teamId ||
    !channel.agentSessionIds?.includes(bot.sessionId)
  )
    throw new AppError(404, 'not_found', 'Channel not found')

  return { bot, channel }
}

/** The posts after index `after` (the latest page without it), oldest first, as they were sent. */
export async function readAsBot(c: BotContext, botSessionId: string) {
  const { channel } = await botChannel(c, botSessionId)
  const query = c.req.query('after')
  const after = query ? Number(query) : channel.messageCount - READ_PAGE - 1

  if (!Number.isInteger(after))
    throw new AppError(400, 'invalid_request', 'after must be a message index')
  const docs = await agentMessages()
    .find({ sessionId: channel.sessionId, userId: channel.userId, index: { $gt: after } })
    .sort({ index: 1 })
    .limit(READ_PAGE + 1)
    .toArray()
  const page = docs.slice(0, READ_PAGE)

  return {
    messages: page.map((doc) => {
      const metadata = parseMessageMetadata(doc.metadata)

      return {
        index: doc.index,
        id: doc.messageId,
        sender: metadata
          ? {
              type: metadata.sender.type,
              id: metadata.sender.id,
              name: metadata.sender.displayName,
            }
          : null,
        sentAt: metadata?.sentAt ?? null,
        text: postText(doc.parts),
      }
    }),
    upTo: page.at(-1)?.index ?? after,
    more: docs.length > READ_PAGE,
  }
}

/** Posts as the Bot, the way its own channel_post does, signed with the token for audit. */
export async function postAsBot(
  c: BotContext,
  botSessionId: string,
  text: string,
  replyTo?: number,
) {
  const { bot, channel } = await botChannel(c, botSessionId)

  await assertSealedPost(bot.teamId, { text })
  const id = await postAsAgent(channel.sessionId, bot, text, [], replyTo, c.get('cliToken')?.id)

  // It left the channel in between.
  if (!id) throw new AppError(404, 'not_found', 'Channel not found')
  // A script has no turn to end, so this channel wakes now: its other agents,
  // never the Bot, each queued once. A turn the Bot is in keeps its other wakes.
  await agentConversations().updateOne(
    { sessionId: bot.sessionId },
    { $pull: { channelWakes: channel.sessionId } },
  )
  await wakeChannelAgents({ ...channel, teamId: bot.teamId }, bot.sessionId)

  return { id }
}
