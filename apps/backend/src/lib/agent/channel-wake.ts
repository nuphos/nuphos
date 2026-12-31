import { randomUUID } from 'node:crypto'

import { OpenAbRpcError } from '@/lib/claude-code-preview/openab-acp-errors'
import { logError } from '@/lib/observability'

import { newestPost } from './channel-newest-post'
import { postedSince } from './channel-unanswered'
import { markChannelRead, unmarkChannelRead } from './db/channel-cursor'
import { channelNotice, inlinePost, noticeChannelId, promptBytes } from './db/channel-notes'
import { readChannelMessages } from './db/channels'
import { agentConversations } from './db/shared'
import { systemSender } from './message-metadata'
import {
  listPendingUserMessages,
  requeuePendingAtHead,
  takePendingUserMessages,
} from './pending-queue'
import { noteReplyFailed } from './reply-failed'

import type { AgentConversation } from './db'
import type { MessageMetadata } from './message-metadata'

export { remindUnanswered } from './channel-unanswered'

/** Who a channel's wake notice is from: the channel, never a person. */
export const channelNoticeSender = (
  teamId: string,
  channel: Pick<AgentConversation, 'sessionId' | 'external'>,
  displayName: string,
): MessageMetadata =>
  channel.external
    ? systemSender({ kind: 'slack-channel', channelId: channel.sessionId }, displayName)
    : systemSender(
        { kind: 'channel', channelId: channel.sessionId },
        displayName,
        `/teams/${teamId}/agent/${channel.sessionId}`,
      )

/** OpenAB's code for a steer the agent did not acknowledge in time: delivery unknown. */
const STEER_UNACKNOWLEDGED = -32001

/**
 * Steers the agent's running turn with the notice and the posts it has not
 * read, through the composer's steer. Only a turn its owner runs takes it, as
 * the composer lets only a turn's actor steer. False when there is no such
 * turn or the runtime cannot take it: the notice then queues.
 */
export async function steerRunningTurn(
  agent: AgentConversation,
  channel: Pick<AgentConversation, 'sessionId' | 'external'>,
  metadata: MessageMetadata,
) {
  // Lazy so importing this does not pull in the runtime graph.
  const [{ addRunChannels, getActiveAgentRunForSession }, { steerConversationRuntime }] =
    await Promise.all([
      import('@/lib/agent/run-store'),
      import('@/lib/claude-code-preview/session-execution-state'),
    ])
  const active = await getActiveAgentRunForSession(agent.userId, agent.sessionId)

  if (!active || (active.actorUserId && active.actorUserId !== agent.userId)) return false
  const notice = { source: 'agent.resource', metadata, renderedText: channelNotice(channel) }
  const { messages, markRead } = await withChannelPosts(agent.sessionId, agent.userId, [notice])

  // Already read, during the very turn it would steer.
  if (!messages[0]) return true
  try {
    await steerConversationRuntime(
      agent,
      { text: messages[0].renderedText, userId: agent.userId, metadata: messages[0].metadata },
      randomUUID(),
    )
  } catch (error) {
    // OpenAB stopped waiting for the agent's answer, not the agent for the steer: the posts
    // are most likely in the turn, so they are taken as an acknowledged steer, not sent again.
    if (!(error instanceof OpenAbRpcError && error.code === STEER_UNACKNOWLEDGED)) return false
  }
  // The turn now answers this channel too, so the channel shows it typing.
  await addRunChannels(agent.userId, active.streamId, [channel.sessionId])
  await markRead()

  return true
}

/** How long a queued notice keeps trying to reach the turn it waits behind. */
export const QUEUED_NOTICE_STEER = { attempts: 15, delayMs: 2_000 }

/**
 * A person's post whose notice queued behind a turn that could not take a
 * steer yet (it was still starting) must not wait for that whole turn to end.
 * Like a waiting message the composer steers, the notice leaves the queue,
 * steers, and goes back to the front if the turn still refuses it. Once no turn
 * runs, the queue starts it as its own turn: on that turn's release, or on the
 * backstop sweep if the turn ended while the notice was off the queue. A give-up
 * here is no release, so a queue waiting out a refusal keeps waiting (#4164).
 */
export function steerQueuedNotice(
  agent: AgentConversation,
  channel: Pick<AgentConversation, 'sessionId' | 'external'>,
  metadata: MessageMetadata,
  noticeId: string,
) {
  // A notice not taken stays queued for the turn's end; one that cannot go back is a failed reply.
  retrySteer(agent, channel, metadata, noticeId).catch((error: unknown) => {
    logError('agent.channel.steer_failed', error, {
      channel_id: channel.sessionId,
      session_id: agent.sessionId,
    })
  })
}

async function retrySteer(
  agent: AgentConversation,
  channel: Pick<AgentConversation, 'sessionId' | 'external'>,
  metadata: MessageMetadata,
  noticeId: string,
) {
  const { userId, sessionId } = agent

  for (let attempt = 0; attempt < QUEUED_NOTICE_STEER.attempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, QUEUED_NOTICE_STEER.delayMs))
    const waiting = (await listPendingUserMessages(userId, sessionId)).find(
      (message) => message.id === noticeId,
    )
    // A turn took it, or another attempt holds it.
    const [notice] = waiting ? await takePendingUserMessages(userId, sessionId, [waiting]) : []

    if (!notice) return
    if (await steerRunningTurn(agent, channel, metadata)) return
    await requeuePendingAtHead(userId, sessionId, [notice]).catch((error: unknown) =>
      noteReplyFailed(channel.sessionId, sessionId, error),
    )
  }
}

/** The chats in one turn split half the 1 MiB a prompt may take evenly; the rest is the turn's. */
const POSTS_BYTES = 512 * 1024

/** The channel a message is the wake notice of, if it is one. */
export const channelIdOf = (message: { source?: string; metadata?: MessageMetadata }) =>
  message.source === 'agent.resource' ? noticeChannelId(message.metadata?.sender?.id) : undefined

/**
 * Puts what a channel notice is about into it: the posts the agent has not read,
 * so it answers what was said rather than relying on it to call channel_read.
 * Nothing is marked read until `markRead`, as the turn is handed over, so
 * channel_read in that turn goes on from the posts it was shown. A refused or
 * failed turn takes that back, and delivers the same posts again. A notice with nothing to show (the agent caught up during the
 * turn it waited behind) is dropped.
 */
export async function withChannelPosts<
  M extends { source?: string; metadata?: MessageMetadata; renderedText: string },
>(agentSessionId: string, ownerId: string, messages: M[]) {
  const kept: M[] = []
  const room = POSTS_BYTES / messages.filter(channelIdOf).length
  // Each channel's place before the notice, the place it was shown up to, and its post count then.
  const read: [AgentConversation, number | undefined, number, number][] = []

  for (const message of messages) {
    const channelId = channelIdOf(message)

    if (!channelId) {
      kept.push(message)
      continue
    }
    const channel = await agentConversations().findOne({ sessionId: channelId })

    if (!channel) {
      kept.push(message)
      continue
    }
    const page = await readChannelMessages(channel, agentSessionId, ownerId, true)

    if (page.messages.length === 0) continue
    if (page.upTo !== undefined)
      read.push([
        channel,
        channel.agentReadIndex?.[agentSessionId],
        page.upTo,
        channel.messageCount,
      ])
    const channelPost = message.metadata && (await newestPost(channel, page))

    kept.push({
      ...message,
      // What people see of it: the newest post, as the agent got it.
      ...(channelPost ? { metadata: { ...message.metadata!, channelPost } } : {}),
      // From the bare notice, so a requeued one does not carry its posts twice.
      renderedText: `${channelNotice(channel)}\n\n${channelPage(page, room)}`,
    })
  }

  return {
    messages: kept,
    /**
     * Marks the posts read; what it returns takes that back. Given the messages
     * of a turn a restart or a refusal cut off, it leaves read each channel the
     * agent posted in since, as that came after its answer (#5554), and returns
     * those messages without that channel's wake. A channel it cannot look in
     * counts as unanswered, so its wake is asked again rather than lost.
     */
    markRead: async () => {
      for (const [channel, , upTo] of read)
        await markChannelRead(channel.sessionId, agentSessionId, upTo)

      return async (cutOff: M[] = []) => {
        const answered = new Set<string>()

        for (const [channel, from, upTo, count] of read)
          if (cutOff.length > 0 && (await answeredSince(channel, agentSessionId, count)))
            answered.add(channel.sessionId)
          else await unmarkChannelRead(channel.sessionId, agentSessionId, from, upTo)

        return cutOff.filter((message) => !answered.has(channelIdOf(message) ?? ''))
      }
    },
  }
}

/** postedSince, where a failed lookup counts as no answer. */
async function answeredSince(
  channel: AgentConversation,
  agentSessionId: string,
  count: number,
): Promise<boolean> {
  try {
    return await postedSince(channel, agentSessionId, count)
  } catch (error) {
    logError('agent.channel.wake_reply_lookup_failed', error, {
      channel_id: channel.sessionId,
      session_id: agentSessionId,
    })

    return false
  }
}

function channelPage(page: Awaited<ReturnType<typeof readChannelMessages>>, room: number): string {
  let left = room
  const inline = (words: string, index: number) => {
    const shown = inlinePost(words, index, left)

    left -= promptBytes(shown)

    return shown
  }
  const files = page.messages.some((message) => message.uploads)
  // Newest first, so when they do not all fit, the post the agent is asked to answer does.
  const messages = page.messages.toReversed().map(({ uploads, ...message }) => ({
    ...message,
    text: inline(message.text, message.index),
    ...(message.replyTo ? { replyTo: inline(message.replyTo, message.index) } : {}),
    ...(uploads ? { files: uploads.length } : {}),
  }))

  return JSON.stringify(
    {
      ...page,
      messages: messages.toReversed(),
      note:
        [
          page.note,
          files &&
            'To get the files of a message on this runtime, call channel_read with before set to its index + 1 and limit 1.',
          page.more && 'More was posted: call channel_read for the rest.',
        ]
          .filter(Boolean)
          .join(' ') || undefined,
    },
    null,
    2,
  )
}
