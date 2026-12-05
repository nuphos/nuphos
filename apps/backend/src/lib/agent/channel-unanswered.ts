import { randomUUID } from 'node:crypto'

import { logError } from '@/lib/observability'

import { noticeChannelId, unansweredNotice } from './db/channel-notes'
import { isChannel, postText } from './db/channels'
import { agentConversations, agentMessages } from './db/shared'
import { toolNameOf } from './db/transcript-tool-output'
import { parseMessageMetadata, systemSender } from './message-metadata'
import { fenceUntrusted } from './untrusted-content'

import type { AgentConversation } from './db'
import type { MessageMetadata } from './message-metadata'
import type { PendingUserMessage } from './pending-messages'

/** startConversationTurn, passed in so this module does not import the turn that calls it. */
type StartTurn = (
  data: {
    userId: string
    teamId: string
    targetSessionId: string
    messageId: string
    locale: string
  },
  target: AgentConversation,
  renderedText: string,
  source: 'agent.resource',
  metadata: MessageMetadata,
) => Promise<{ run: Promise<unknown> }>

/**
 * A Bot speaks in a chat only with channel_post, so a turn a person's post or
 * answer woke can end with the reply only in its own transcript (#5162). When
 * such a turn ends normally, each chat that woke it and is the Bot's to answer
 * (its 1:1 chat, or a group it leads), whose newest post is still that
 * person's, gets one more turn: a Nuphos notice carrying the post. That notice
 * is no chat's wake, so it never leads to another; `agentRemindedIndex` keeps
 * it to one per post when the same post woke several turns.
 */
export async function remindUnanswered(
  agent: AgentConversation,
  woke: readonly Pick<PendingUserMessage, 'id' | 'source' | 'metadata' | 'answers'>[],
  finishReason: string | undefined,
  start: StartTurn,
): Promise<void> {
  if (finishReason !== 'stop') return
  const { sessionId } = agent

  for (const channelId of new Set(woke.flatMap((m) => wokenBy(m) ?? m.answers?.channelId ?? [])))
    await remindOne(agent, channelId, start).catch((error: unknown) => {
      logError('agent.channel.remind_failed', error, {
        channel_id: channelId,
        session_id: sessionId,
      })
    })
  // One reminder per sender, however many of its messages woke the turn.
  const bySender = new Map(
    woke
      .filter((m) => m.source === 'agent.thread' && !m.id.startsWith('task-report-'))
      .map((m) => [m.metadata?.sourceSessionId, m] as const)
      .reverse(),
  )

  for (const message of bySender.values())
    await remindUnreported(agent, message, start).catch((error: unknown) => {
      logError('agent.thread.remind_failed', error, {
        message_id: message.id,
        session_id: sessionId,
      })
    })
}

/**
 * The same for another conversation's message (#5833): a turn's own text never
 * reaches the agent that sent it, so a turn that ended without sending it
 * anything gets one more, a Nuphos notice that is no agent's message and so is
 * never reminded itself. Only the agent that was asked is reminded, and a Task's
 * report_task needs no answer.
 */
async function remindUnreported(
  agent: AgentConversation,
  message: Pick<PendingUserMessage, 'id' | 'source' | 'metadata'>,
  start: StartTurn,
) {
  const { sessionId, userId, teamId } = agent
  const sender = message.metadata?.sourceSessionId

  if (message.source !== 'agent.thread' || message.metadata?.sender.type !== 'agent') return
  if (!sender || !teamId || message.id.startsWith('task-report-')) return
  const woke = await agentMessages().findOne({ sessionId, userId, messageId: message.id })
  const asker = await agentConversations().findOne(
    { sessionId: sender },
    { projection: { archivedAt: 1, parentSessionId: 1 } },
  )

  // A sender that is gone or archived has nobody to read the result, and a Task's message to its parent needs no answer.
  if (!asker || asker.archivedAt || asker.parentSessionId === sessionId) return
  if (!woke || !(await askedBy(agent, sender))) return
  const since = await agentMessages()
    .find({ sessionId, userId, index: { $gt: woke.index } })
    .toArray()

  if (since.some((m) => m.parts.some((part) => reportsTo(part, sender)))) return
  const name = message.metadata.sender.displayName
  const { run } = await start(
    {
      userId,
      teamId,
      targetSessionId: sessionId,
      messageId: randomUUID(),
      locale: agent.metadata?.locale ?? 'en-US',
    },
    agent,
    `Your last turn ended without sending anything to ${name} (threadId ${sender}), whose message woke it: your turn's own text is never shown to that agent. ` +
      'If that message handed you work, send it the result now, once: with report_task when it is your parent, otherwise with send_message_to_thread. ' +
      'If it was a report, an answer or an acknowledgement, end the turn without sending.',
    'agent.resource',
    systemSender('nuphos', 'Nuphos', `/teams/${teamId}/agent/${sender}`),
  )

  run.catch((error: unknown) => {
    logError('agent.thread.remind_failed', error, { message_id: message.id, session_id: sessionId })
  })
}

/**
 * Whether `sender` asked this agent rather than answered it: the pair's first
 * message was the sender's. A delegator reading its delegate's report owes no answer.
 */
async function askedBy(agent: AgentConversation, sender: string): Promise<boolean> {
  const first = await agentMessages().findOne(
    { sessionId: agent.sessionId, userId: agent.userId, 'metadata.sourceSessionId': sender },
    { sort: { index: 1 } },
  )
  const earlier =
    first &&
    (await agentMessages().findOne(
      {
        sessionId: sender,
        'metadata.sourceSessionId': agent.sessionId,
        createdAt: { $lt: first.createdAt },
      },
      { projection: { _id: 1 } },
    ))

  return Boolean(first) && !earlier
}

/** Whether a stored part is a report_task, or a send_message_to_thread to `threadId`. */
function reportsTo(part: unknown, threadId: string): boolean {
  if (!part || typeof part !== 'object') return false
  const name = toolNameOf(part as Record<string, unknown>) ?? ''
  const { input } = part as { input?: unknown }

  if (name.endsWith('report_task')) return true

  return (
    name.endsWith('send_message_to_thread') &&
    (input as { threadId?: unknown } | undefined)?.threadId === threadId
  )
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

/** channelIdOf: channel-wake re-exports this module, so this cannot import it from there. */
const wokenBy = (m: Pick<PendingUserMessage, 'source' | 'metadata'>) =>
  m.source === 'agent.resource' ? noticeChannelId(m.metadata?.sender?.id) : undefined

async function remindOne(agent: AgentConversation, channelId: string, start: StartTurn) {
  const { sessionId } = agent
  const channel = await agentConversations().findOne({ sessionId: channelId })

  if (!channel?.teamId || !isChannel(channel)) return
  if (channel.agentSessionIds?.length !== 1 && channel.leadAgentSessionId !== sessionId) return
  const newest = await agentMessages().findOne({
    sessionId: channelId,
    userId: channel.userId,
    index: channel.messageCount - 1,
  })
  const metadata = parseMessageMetadata(newest?.metadata)

  // The Bot's own post is newest once it answered.
  if (!newest || metadata?.sender.type !== 'user') return
  // A post it has not been shown has its own wake coming. An answer to its card it was given.
  if (!metadata.requestId && (channel.agentReadIndex?.[sessionId] ?? -1) < newest.index) return
  const reminded = `agentRemindedIndex.${sessionId}`
  const claimed = await agentConversations().updateOne(
    {
      sessionId: channelId,
      $or: [{ [reminded]: { $exists: false } }, { [reminded]: { $lt: newest.index } }],
    },
    { $set: { [reminded]: newest.index } },
  )

  if (claimed.modifiedCount === 0) return
  const post = fenceUntrusted(
    'channel-message',
    `${metadata.sender.displayName}: ${postText(newest.parts)}`,
    '',
  ).trimEnd()
  // Queued behind the turn that just ended.
  const { run } = await start(
    {
      userId: agent.userId,
      teamId: channel.teamId,
      targetSessionId: sessionId,
      messageId: randomUUID(),
      locale: agent.metadata?.locale ?? 'en-US',
    },
    agent,
    `${unansweredNotice(channel)}\n\n${post}`,
    'agent.resource',
    systemSender('nuphos', 'Nuphos', `/teams/${channel.teamId}/agent/${channelId}`),
  )

  run.catch((error: unknown) => {
    logError('agent.channel.remind_failed', error, { channel_id: channelId, session_id: sessionId })
  })
}
