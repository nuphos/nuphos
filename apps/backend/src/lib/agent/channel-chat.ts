import { randomUUID } from 'node:crypto'

import { getTeamMembership } from '@/lib/identity'
import { isUpstreamRateLimit } from '@/lib/claude-code-preview/acp-refusal-notice'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'

import { externalPost } from './channel-external-post'
import { replyQuote } from './channel-reply'
import { channelNoticeSender, steerQueuedNotice, steerRunningTurn } from './channel-wake'
import { agentMessages, appendConversationMessages, getConversationBySessionId } from './db'
import { guestOf } from './db/bot-guests'
import { speakingBot } from './db/bot-membership'
import { channelNotice } from './db/channel-notes'
import { chatName, isChannel } from './db/channels'
import { clearReplyFailed } from './db/participants'
import { bumpConversationActivity } from './db/read-state'
import { agentConversations } from './db/shared'
import { notePost } from './mentions'
import { takeCreatedTriggers } from './pending-created-triggers'
import { listPendingUserMessages } from './pending-queue'
import { lastTurnTooLong, noteReplyFailed } from './reply-failed'

import type { AgentConversation } from './db'
import type { MessageMetadata } from './message-metadata'

type Post = { id: string; text: string; metadata: MessageMetadata; files?: object[] }

/**
 * Records a message, with its `files` parts. A person's post wakes the channel's
 * agents now; an agent's (`authorSessionId`) waits for the turn that wrote it to
 * end, so all it said that turn wakes the others once. A resent id is stored and announced once.
 */
export async function postChannelMessage(
  channel: AgentConversation,
  post: Post,
  authorSessionId?: string,
  /** The session whose turn wrote it: a Task's, when it posts in its Bot's name. */
  turnSessionId = authorSessionId,
): Promise<boolean> {
  const teamId = channel.teamId

  if (!teamId || (await hasChannelPost(channel, post.id))) return false
  await appendConversationMessages({
    sessionId: channel.sessionId,
    userId: channel.userId,
    teamId,
    messages: [
      {
        id: post.id,
        role: 'user',
        parts: [...(post.text ? [{ type: 'text', text: post.text }] : []), ...(post.files ?? [])],
        metadata: post.metadata,
      },
    ],
  })
  await bumpConversationActivity(channel.sessionId, channel.userId)
  await notePost({ ...channel, teamId }, post, authorSessionId !== undefined)
  if (authorSessionId) {
    // It replied: its couldn't-reply record no longer says how it is.
    await clearReplyFailed(channel.sessionId, authorSessionId)
    await agentConversations().updateOne(
      { sessionId: turnSessionId },
      { $addToSet: { channelWakes: channel.sessionId } },
    )
  } else await wakeChannelAgents({ ...channel, teamId }, undefined)

  return true
}

/** Whether a post with this id is on the record: a resent one is stored once. */
export async function hasChannelPost(
  channel: Pick<AgentConversation, 'sessionId' | 'userId'>,
  id: string,
): Promise<boolean> {
  const found = await agentMessages().findOne(
    { sessionId: channel.sessionId, userId: channel.userId, messageId: id },
    { projection: { _id: 1 } },
  )

  return found !== null
}

/**
 * An agent's turn ended: each channel it posted in wakes its other agents once,
 * with everything it said. No count stops agents waking each other: the channel
 * guidance has them post only when it has to do with them (#5454).
 */
export async function wakeAfterTurn(agentSessionId: string): Promise<void> {
  const agent = await agentConversations().findOneAndUpdate(
    { sessionId: agentSessionId, channelWakes: { $exists: true } },
    { $unset: { channelWakes: '' } },
    { returnDocument: 'before' },
  )

  if (!agent) return
  // A Task posts in its Bot's name: the Bot is not woken by its own post.
  const { sessionId: author } = await speakingBot(agent).catch(() => agent)

  for (const channelId of agent.channelWakes ?? []) {
    const channel = await getConversationBySessionId(channelId)

    if (channel?.teamId && isChannel(channel))
      await wakeChannelAgents({ ...channel, teamId: channel.teamId }, author)
  }
}

export async function wakeChannelAgents(
  channel: AgentConversation & { teamId: string },
  authorSessionId: string | undefined,
): Promise<void> {
  const recipients = (channel.agentSessionIds ?? []).filter((id) => id !== authorSessionId)

  if (recipients.length === 0) return
  await Promise.all(
    recipients.map((sessionId) =>
      notifyAgent(channel, sessionId, authorSessionId !== undefined).catch((error: unknown) => {
        logError('agent.channel.wake_failed', error, {
          channel_id: channel.sessionId,
          session_id: sessionId,
        })

        return noteReplyFailed(channel.sessionId, sessionId, error)
      }),
    ),
  )
}

/**
 * Posts in a channel in this agent's name. channel_post is the only way an agent
 * speaks there: a channel-woken turn's own text stays in its transcript.
 */
export async function postAsAgent(
  channelId: string,
  agent: Pick<AgentConversation, 'sessionId' | 'title' | 'agentRuntime'>,
  text: string,
  files: object[] = [],
  /** The index of the one post it answers, which it then quotes unless that post is the newest. */
  replyTo?: number,
  /** The Bot token a script posted with, kept for audit. */
  cliTokenId?: string,
  /** The Task that wrote the post in the Bot's name. */
  via?: string,
  /** Answer in a thread under the post answered, where the channel is in Slack. */
  inThread?: boolean,
): Promise<string | undefined> {
  const channel = await getConversationBySessionId(channelId)

  if (!channel || !isChannel(channel) || !channel.agentSessionIds?.includes(agent.sessionId))
    return undefined
  const quote = await replyQuote(channel, replyTo)
  // Under the newest post a quote only repeats it. Slack threads by the quote, so keeps it.
  const later = { sessionId: channel.sessionId, userId: channel.userId, index: { $gt: replyTo } }
  const shown = quote && (channel.external || (await agentMessages().findOne(later)))
  // An external chat's people are in Slack or Telegram: the post is a message there, or nothing.
  const { id, telegramThreadId } = channel.external
    ? await externalPost(channel, agent, text, files, quote, inThread === true)
    : { id: randomUUID() }
  const createdTriggers = await takeCreatedTriggers(channel.sessionId, agent.sessionId)

  await postChannelMessage(
    channel,
    {
      id,
      text,
      metadata: {
        version: 1,
        sender: {
          type: 'agent',
          id: agent.sessionId,
          displayName: agent.title || 'Nuphos agent',
          ...(agent.agentRuntime ? { agentRuntime: agent.agentRuntime } : {}),
        },
        source: 'agent.thread',
        ...(telegramThreadId ? { telegramThreadId } : {}),
        sourceSessionId: via ?? agent.sessionId,
        sentAt: new Date().toISOString(),
        ...(shown ? { replyTo: quote } : {}),
        ...(createdTriggers.length > 0 ? { createdTriggers } : {}),
        ...(cliTokenId ? { cliTokenId } : {}),
      },
      files,
    },
    agent.sessionId,
    via,
  )

  return id
}

/**
 * Whether `agent` can answer in `channel`: active, in the same team, not a channel
 * itself, its owner is still on the team, and still public when brought in as a guest.
 */
export async function canAnswerIn(
  channel: Pick<AgentConversation, 'teamId' | 'userId' | 'participantIds' | 'guestAgentIds'>,
  agent: AgentConversation | null | undefined,
): Promise<boolean> {
  // An archived agent stays archived: a channel post does not wake it back.
  if (
    !channel.teamId ||
    !agent?.teamId ||
    agent.teamId !== channel.teamId ||
    isChannel(agent) ||
    agent.archivedAt
  )
    return false
  // An agent runs as its owner, so it goes quiet once its owner leaves the team.
  if (!(await getTeamMembership(agent.userId, channel.teamId))) return false
  // Brought in by a teammate, without its owner, it answers only while public (#5683).
  if (!agent.public && guestOf(channel, agent.sessionId, agent.userId)) return false

  return true
}

/**
 * Tells an agent its channel has news. A person's post reaches a running turn
 * at once, steered in like a follow-up typed in the conversation, or as soon as
 * a starting turn can take it; otherwise an idle agent starts a turn now and a
 * busy one finds the notice in its queue when that turn ends. One notice per agent and channel waits at a time, and the
 * agent then reads all of it, so a second notice is dropped here and costs
 * nothing.
 */
export async function notifyAgent(
  channel: AgentConversation & { teamId: string },
  sessionId: string,
  fromAgent: boolean,
) {
  const agent = await getConversationBySessionId(sessionId)

  if (!agent || !(await canAnswerIn(channel, agent))) return
  // Its last turn here failed as too long for its model, as every one would until it is moved.
  if (lastTurnTooLong(channel, sessionId)) return
  // The title is a member's words, so it travels only in the metadata.
  const metadata = channelNoticeSender(channel.teamId, channel, wakeName(channel))

  // An agent's posts still wait for the turn to end: one wake per turn (#1458).
  if (!fromAgent && (await steerRunningTurn(agent, channel, metadata))) return
  const waiting = (await listPendingUserMessages(agent.userId, sessionId)).find(
    (message) => message.metadata?.sender?.id === metadata.sender.id,
  )
  const queued = waiting?.id ?? (await startNotice(channel, agent, metadata))

  // A turn still starting refused the steer above: the post must not wait for its end.
  if (queued && !fromAgent) steerQueuedNotice(agent, channel, metadata, queued)
}

/** What the Bot's own conversation calls the chat that woke it: a Slack channel by its Slack name. */
export const wakeName = (channel: AgentConversation) =>
  channel.external === 'slack'
    ? `Slack #${(channel.title ?? '').replace(/^#/, '')}`
    : channel.external === 'telegram'
      ? `Telegram ${channel.title ?? 'chat'}`
      : chatName(channel) || 'Nuphos channel'

const isRuntimeGone = (error: unknown) =>
  error instanceof AppError && error.code === 'runtime_not_found'

/** Starts the notice's turn, or queues it: the id of a queued notice. */
async function startNotice(
  channel: AgentConversation & { teamId: string },
  agent: AgentConversation,
  metadata: MessageMetadata,
): Promise<string | undefined> {
  const messageId = randomUUID()
  // Lazy so importing this does not pull in the route graph.
  const { startConversationTurn } = await import('./conversation-turn')
  const { status, run } = await startConversationTurn(
    {
      userId: agent.userId,
      teamId: channel.teamId, // The agent's too: only the channel's team wakes.
      targetSessionId: agent.sessionId,
      messageId,
      locale: agent.metadata?.locale ?? 'en-US',
    },
    agent,
    // Fixed per channel, so the queue's dedupe keeps one.
    channelNotice(channel),
    'agent.resource',
    metadata,
  )

  // The channel already has its line: runTurn reports a notice it could not run.
  run.catch((error: unknown) => {
    logError(
      'agent.channel.turn_failed',
      error,
      { team_id: channel.teamId, channel_id: channel.sessionId, session_id: agent.sessionId },
      // The owner's to fix, and woken again on each reconnect until they do: not ours to page on.
      isUpstreamRateLimit(error) || isRuntimeGone(error) ? 'warn' : 'error',
    )
  })

  return status === 'queued' ? messageId : undefined
}
