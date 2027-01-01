import { randomUUID } from 'node:crypto'

import { logError } from '@/lib/observability'

import { inlinePost, noticeChannelId, unansweredNotice } from './db/channel-notes'
import { isChannel, postText } from './db/channels'
import { clearReplyFailed } from './db/participants'
import { agentConversations, agentMessages } from './db/shared'
import { parseMessageMetadata, systemSender } from './message-metadata'
import { remindUnreportedThreads } from './thread-unreported'
import { fenceUntrusted } from './untrusted-content'

import type { AgentConversation } from './db'
import type { PendingUserMessage } from './pending-messages'
import type { StartTurn } from './thread-unreported'

/** How many turn ends one unanswered post is reminded at, per Bot. */
export const MAX_REMINDERS = 3

/**
 * A Bot speaks in a chat only with channel_post, so a turn a person's post or
 * answer woke can end with the reply only in its own transcript (#5162). When
 * such a turn ends normally, each chat that woke it and is the Bot's to answer
 * (its 1:1 chat, or a group it leads or that has no lead), whose newest post is still that
 * person's, gets one more turn: a Nuphos notice carrying the post. That notice
 * is no chat's wake, so it never cascades by itself; its own turn's end is
 * checked the same way, and `agentReminders` caps a post at MAX_REMINDERS per Bot
 * however many turns woke on it.
 */
export async function remindUnanswered(
  agent: AgentConversation,
  woke: readonly Pick<PendingUserMessage, 'id' | 'source' | 'metadata' | 'answers'>[],
  finishReason: string | undefined,
  start: StartTurn,
): Promise<void> {
  if (finishReason !== 'stop') return
  const { sessionId } = agent

  for (const channelId of new Set(woke.flatMap((m) => wokenBy(m) ?? m.answers?.channelId ?? []))) {
    // Its turn ran, so its couldn't-reply record no longer says how it is, though it did not post.
    await clearReplyFailed(channelId, sessionId).catch(() => undefined)
    await remindOne(agent, channelId, start).catch((error: unknown) => {
      logError('agent.channel.remind_failed', error, {
        channel_id: channelId,
        session_id: sessionId,
      })
    })
  }
  await remindUnreportedThreads(agent, woke, start)
}

/**
 * Whether the agent posted in the chat at `index` or later: given the chat's
 * post count as a turn began, whether that turn answered there.
 */
export async function postedSince(
  channel: Pick<AgentConversation, 'sessionId' | 'userId'>,
  agentSessionId: string,
  index: number,
): Promise<boolean> {
  const post = await agentMessages().findOne(
    {
      sessionId: channel.sessionId,
      userId: channel.userId,
      index: { $gte: index },
      'metadata.sender.id': agentSessionId,
    },
    { projection: { _id: 1 } },
  )

  return post !== null
}

/** A reminder's sender: its turn's end is checked again, so a Bot that stays silent is reminded until the cap. */
const REMINDER_SENDER_PREFIX = 'nuphos:channel-reminder:'

/** channelIdOf: channel-wake re-exports this module, so this cannot import it from there. */
const wokenBy = (m: Pick<PendingUserMessage, 'source' | 'metadata'>) => {
  const id = m.metadata?.sender.id

  if (m.source !== 'agent.resource') return

  return id?.startsWith(REMINDER_SENDER_PREFIX)
    ? id.slice(REMINDER_SENDER_PREFIX.length)
    : noticeChannelId(id)
}

/**
 * The chat's newest post, past the records of answers to questions asked elsewhere: the
 * asker was given those, so they neither wait for the Bot nor hide a post that does.
 */
async function newestForBot(channelId: string, channel: AgentConversation) {
  for (let index = channel.messageCount - 1; index >= 0; index -= 1) {
    const newest = await agentMessages().findOne({
      sessionId: channelId,
      userId: channel.userId,
      index,
    })
    const metadata = parseMessageMetadata(newest?.metadata)

    if (!metadata?.askedBy) return { newest, metadata }
  }

  return { newest: null, metadata: undefined }
}

async function remindOne(agent: AgentConversation, channelId: string, start: StartTurn) {
  const { sessionId } = agent
  const channel = await agentConversations().findOne({ sessionId: channelId })

  if (!channel?.teamId || !isChannel(channel)) return
  // A group with a lead leaves it to the lead; one without (#6346) leaves it to each Bot that was woken.
  if (channel.leadAgentSessionId && channel.leadAgentSessionId !== sessionId) return
  const { newest, metadata } = await newestForBot(channelId, channel)

  // The Bot's own post is newest once it answered.
  if (!newest || metadata?.sender.type !== 'user') return
  // A post it has not been shown has its own wake coming. An answer to its card it was given.
  if (!metadata.requestId && (channel.agentReadIndex?.[sessionId] ?? -1) < newest.index) return
  const reminded = `agentReminders.${sessionId}`
  const last = channel.agentReminders?.[sessionId]
  const count = last?.index === newest.index ? last.count : 0

  if (count >= MAX_REMINDERS) return
  const claimed = await agentConversations().updateOne(
    {
      sessionId: channelId,
      ...(last
        ? { [`${reminded}.index`]: last.index, [`${reminded}.count`]: last.count }
        : { [reminded]: { $exists: false } }),
    },
    { $set: { [reminded]: { index: newest.index, count: count + 1 } } },
  )

  if (claimed.modifiedCount === 0) return
  const words = `${metadata.sender.displayName}: ${postText(newest.parts)}`
  const fenced = fenceUntrusted('channel-message', words, '').trimEnd()
  // channel_read returns no answer to a card, so that one is carried whole.
  const post = metadata.requestId ? fenced : inlinePost(fenced, newest.index)
  // Queued behind the turn that just ended.
  const { run } = await start(
    {
      userId: agent.userId,
      teamId: channel.teamId,
      targetSessionId: sessionId,
      messageId: randomUUID(),
      locale: agent.metadata?.locale ?? 'en-US',
      // It may answer there unattended, as the wake it follows could.
      speaksIn: channelId,
    },
    agent,
    `${unansweredNotice(channel)}\n\n${post}`,
    'agent.resource',
    systemSender(
      { kind: 'nuphos', subkind: `channel-reminder:${channelId}` },
      'Nuphos',
      `/teams/${channel.teamId}/agent/${channelId}`,
    ),
  )

  run.catch((error: unknown) => {
    logError('agent.channel.remind_failed', error, { channel_id: channelId, session_id: sessionId })
  })
}
