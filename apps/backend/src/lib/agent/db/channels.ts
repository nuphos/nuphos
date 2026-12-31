import { AppError } from '@/lib/errors'
import { sealedFor } from '@/lib/identity/encryption'

import { resolveConversationAccessList } from '../devices/conversation-computer'
import { parseMessageMetadata } from '../message-metadata'
import { fenceUntrusted } from '../untrusted-content'

import { canReply, readableConversationScope } from './access'
import { chatName } from './archive'
import { artifactNotes } from './artifact-notes'
import { guestOf } from './bot-guests'
import { markChannelRead } from './channel-cursor'
import { fromOwner, fromRequesterBot, readNote, requesterBots } from './channel-notes'
import { agentConversations, agentMessages } from './shared'

import type { AgentConversation } from './shared'
import type { ConversationMeeting } from '@/lib/meetings/usage'

export { chatName }

/** A channel holds people and Bot sessions; it runs no agent of its own. */
export type ChannelFields = {
  /** Absent is an ordinary agent conversation. */
  kind?: 'channel'
  /**
   * A Slack channel's or Telegram chat's hidden record (#3702): the Bots talk there, and no
   * person ever sees it in Nuphos, so no listing returns it.
   */
  external?: 'slack' | 'telegram'
  /** Started as a group chat: never a Bot's 1:1 chat, even with only one Bot in it. */
  group?: true
  /** Opened by a Bot asking one teammate's Bot alone (#6620): the Bots' own chat, not a person's. */
  botToBot?: true
  /** Small, server-encoded WebP shared only through authorized conversation reads. */
  groupPhoto?: string
  agentSessionIds?: string[]
  /**
   * The Bots a teammate brought in while public (#5683): where their owner is not in the
   * chat, they answer only while public.
   */
  guestAgentIds?: string[]
  /**
   * When each such Bot was in the chat. Its owner may read what was posted then, and
   * nothing from before it came or after it left.
   */
  guestSpans?: GuestSpan[]
  /** An ordinary member selected as the group's lead; never an access grant. */
  leadAgentSessionId?: string
  /** The index of the last channel message each agent has read, by session id. */
  agentReadIndex?: Record<string, number>
  /** The last person's post each agent was woken again to answer, and how many times, by session id. */
  agentReminders?: Record<string, { index: number; count: number }>
  /** Each other member's read marker, by user id, like the owner's `readSeq`. */
  memberReadSeq?: Record<string, number>
  /** On an agent: the channels it posted in this turn, woken once when the turn ends. */
  channelWakes?: string[]
  /**
   * People @mentioned here, or invited `by` someone, who have not posted since: their entry.
   * In a channel, a mention also goes once they read up to the latest activity
   * (`markConversationRead`).
   */
  mentions?: Record<string, { messageId: string; at: Date; by?: { id: string; name: string } }>
  /**
   * On a Task: the live call it is in, whose speech and chat arrive as its messages. Kept once
   * the call ends, with `endedAt` and duration, so it still counts toward the team's meeting usage.
   */
  meeting?: ConversationMeeting
}

export type GuestSpan = { agentSessionId: string; from: Date; to?: Date }

export function isChannel(conversation: ChannelFields | null | undefined): boolean {
  return conversation?.kind === 'channel'
}

/** A channel has no agent of its own, so no turn ever runs in one. */
export function assertNotChannel(conversation: ChannelFields | null | undefined) {
  if (isChannel(conversation))
    throw new AppError(409, 'channel_conversation', 'A channel has no agent of its own to run')
}

export { addChannelAgent, removeChannelAgent } from './bot-membership'

/** Only a Bot's owner can bring it into a channel of this team. */
export async function ownsChannelAgent(agentSessionId: string, userId: string, teamId: string) {
  const agent = await agentConversations().findOne({ sessionId: agentSessionId })

  if (!agent || agent.teamId !== teamId || isChannel(agent))
    throw new AppError(404, 'not_found', 'Agent conversation not found')

  return agent.userId === userId
}

/** A stored chat post's words. */
export function postText(parts: readonly unknown[] | undefined): string {
  return (parts ?? [])
    .flatMap((part) => {
      const { type, text } = part as { type?: unknown; text?: unknown }

      return type === 'text' && typeof text === 'string' ? [text] : []
    })
    .join('\n')
}

/** The upload groups a stored chat post carries. */
function channelUploadIds(parts: readonly unknown[] | undefined): string[] {
  return (parts ?? []).flatMap((part) => {
    const { type, groupId } = part as { type?: unknown; groupId?: unknown }

    return (type === 'transfer-upload' || type === 'transfer-download') &&
      typeof groupId === 'string'
      ? [groupId]
      : []
  })
}

// A turn's worth of reading. An agent new to the channel starts at its latest page.
export const READ_PAGE = 50

/**
 * What the agent has not read yet, oldest first, and moves its cursor past it.
 * `peek` leaves the cursor for the caller to move to `upTo`, the last post, once
 * the posts are delivered.
 */
export async function readChannelMessages(
  channel: Pick<
    AgentConversation,
    | 'sessionId'
    | 'userId'
    | 'messageCount'
    | 'agentReadIndex'
    | 'agentSessionIds'
    | 'instructions'
    | 'leadAgentSessionId'
    | 'kind'
    | 'group'
    | 'participantIds'
    | 'guestAgentIds'
  >,
  agentSessionId: string,
  /** The reading agent's owner, whose posts carry `fromOwner`. */
  ownerId: string,
  peek = false,
  /** Reads the posts before `before` (default: the newest) regardless of the cursor, and leaves it. */
  history?: { before?: number; limit?: number },
) {
  const after = channel.agentReadIndex?.[agentSessionId] ?? channel.messageCount - READ_PAGE - 1
  const size = history?.limit ?? READ_PAGE
  const base = {
    sessionId: channel.sessionId,
    userId: channel.userId,
    // Nor is an answer to a question card: the agent that asked was given it as it was given.
    'metadata.requestId': { $exists: false },
  }
  const found = history
    ? await agentMessages()
        .find({ ...base, index: { $lt: history.before ?? channel.messageCount } })
        .sort({ index: -1 })
        .limit(size + 1)
        .toArray()
    : await agentMessages()
        .find({
          ...base,
          index: { $gt: after },
          // Its own posts are not news to it, and must not push others' off the page.
          // What a Task wrote in its name is, since it did not write that itself.
          $or: [
            { 'metadata.sender.id': { $ne: agentSessionId } },
            {
              $nor: [
                { 'metadata.sourceSessionId': agentSessionId },
                { 'metadata.sourceSessionId': { $exists: false } },
              ],
            },
          ],
        })
        .sort({ index: 1 })
        .limit(size + 1)
        .toArray()
  const docs = history ? found.toReversed() : found
  const page = history ? docs.slice(-size) : docs.slice(0, size)
  // A teammate's direct chat with this Bot, even once others join: their posts ask it for work (#5683).
  const requester =
    guestOf(channel, agentSessionId, ownerId) && !channel.group ? channel.userId : undefined
  const requesterBotIds = requester
    ? await requesterBots(
        channel,
        requester,
        page.flatMap((doc) => parseMessageMetadata(doc.metadata)?.sender.id ?? []),
      )
    : new Set<string>()
  const last = page.at(-1)

  if (last && !peek && !history)
    await markChannelRead(channel.sessionId, agentSessionId, last.index)

  return {
    messages: page.map((doc) => {
      const metadata = parseMessageMetadata(doc.metadata)
      // Members' words, fenced so nothing in them can pose as an instruction.
      const fenced = (words: string) =>
        fenceUntrusted('channel-message', sealedFor(channel.sessionId, words), '').trimEnd()
      const uploads = channelUploadIds(doc.parts)

      return {
        index: doc.index,
        // What message_react names the post by.
        messageId: doc.messageId,
        sender: metadata
          ? {
              type: metadata.sender.type,
              id: metadata.sender.id,
              name: metadata.sender.displayName,
              ...(fromOwner(metadata, ownerId)
                ? { fromOwner: true }
                : requester &&
                    (fromOwner(metadata, requester) || fromRequesterBot(metadata, requesterBotIds))
                  ? { fromRequester: true }
                  : {}),
            }
          : null,
        sentAt: metadata?.sentAt ?? null,
        text: fenced([postText(doc.parts), ...artifactNotes(doc.parts)].join('\n')),
        // The earlier post it answers.
        ...(metadata?.replyTo
          ? { replyTo: fenced(`${metadata.replyTo.authorName}: ${metadata.replyTo.text}`) }
          : {}),
        // Files posted with it, placed on the reader's runtime by channel_read.
        ...(uploads.length > 0 ? { uploads } : {}),
      }
    }),
    // History has no place to move to: the next `before` is the first message's index.
    ...(history ? {} : { upTo: last?.index }),
    // For history, whether older posts remain.
    more: docs.length > size,
    ...(channel.instructions
      ? { sharedInstructions: fenceUntrusted('channel-setup', channel.instructions, '') }
      : {}),
    ...(channel.leadAgentSessionId && channel.agentSessionIds?.includes(channel.leadAgentSessionId)
      ? { leadAgentSessionId: channel.leadAgentSessionId }
      : {}),
    note: readNote(channel),
  }
}

/**
 * Where the viewer was @mentioned or invited and has not posted since (nor, for a
 * mention in a channel, read up to the latest activity), the newest first.
 * Not where they cannot reply now: they could never post to clear it.
 */
export async function listChannelMentions(teamId: string, viewerId: string) {
  const mentioning = await agentConversations()
    .find(
      readableConversationScope({ [`mentions.${viewerId}`]: { $exists: true } }, viewerId, teamId),
    )
    .toArray()
  const access = await resolveConversationAccessList(mentioning, viewerId)
  const channels = mentioning.filter((_, index) => canReply(access[index] ?? null))
  const found = await Promise.all(
    channels.map(async (channel) => {
      const mention = channel.mentions?.[viewerId]
      const message =
        mention &&
        !mention.by &&
        (await agentMessages().findOne({
          sessionId: channel.sessionId,
          userId: channel.userId,
          messageId: mention.messageId,
        }))

      if (!mention || (!message && !mention.by)) return []
      const metadata = message && parseMessageMetadata(message.metadata)

      return [
        {
          channelId: channel.sessionId,
          kind: isChannel(channel) ? 'channel' : 'agent',
          title: chatName(channel),
          messageId: mention.messageId,
          at: mention.at.toISOString(),
          invited: Boolean(mention.by),
          sender: mention.by
            ? { type: 'user', ...mention.by }
            : metadata
              ? {
                  type: metadata.sender.type,
                  id: metadata.sender.id,
                  name: metadata.sender.displayName,
                }
              : null,
          text: message ? postText(message.parts) : '',
        },
      ]
    }),
  )

  return found.flat().sort((a, b) => b.at.localeCompare(a.at))
}
