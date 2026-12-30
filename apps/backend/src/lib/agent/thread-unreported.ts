import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'

import { openInputRequests } from './db/pending-decision'
import { agentConversations, agentMessages } from './db/shared'
import { toolNameOf } from './db/transcript-tool-output'
import { systemSender } from './message-metadata'
import { taskReports } from './task-reports'

import type { AgentConversation } from './db'
import type { MessageMetadata } from './message-metadata'
import type { PendingUserMessage } from './pending-messages'

/** startConversationTurn, passed in so these modules do not import the turn that calls them. */
export type StartTurn = (
  data: {
    userId: string
    teamId: string
    targetSessionId: string
    messageId: string
    locale: string
    speaksIn?: string
  },
  target: AgentConversation,
  renderedText: string,
  source: 'agent.resource',
  metadata: MessageMetadata,
) => Promise<{ run: Promise<unknown> }>

type WokeMessage = Pick<PendingUserMessage, 'id' | 'source' | 'metadata'>

/** A thread reminder's sender id; its turn end notifies a child Task's parent if still unreported. */
const THREAD_REMINDER_PREFIX = 'nuphos:thread-reminder:'
const RESOURCE_SOURCE = 'agent.resource' as const
/** How long a reminder or notice the queue refused waits for its one other try. */
const QUEUE_RETRY_MS = 5_000

/**
 * Checks delegated thread wakes at turn end (#5833): reminds once when nothing
 * reached the sender, and notifies a child Task's parent once if its reminder
 * turn still ended without a recorded TaskReport or an open decision card.
 */
export async function remindUnreportedThreads(
  agent: AgentConversation,
  woke: readonly WokeMessage[],
  start: StartTurn,
): Promise<void> {
  const { sessionId } = agent
  // One reminder per sender, however many of its messages woke the turn.
  const bySender = new Map(
    woke
      .filter((m) => m.source === 'agent.thread' && !m.id.startsWith('task-report-'))
      .map((m) => [m.metadata?.sourceSessionId, m] as const)
      .reverse(),
  )

  for (const message of bySender.values())
    await retryIfQueueRefused(() => remindUnreported(agent, message, start)).catch(
      (error: unknown) => {
        logError('agent.thread.remind_failed', error, {
          message_id: message.id,
          session_id: sessionId,
        })
      },
    )
  const reminders = new Map(
    woke.flatMap((m) => {
      const parsed = threadReminderOf(m)

      return parsed && !bySender.has(parsed.parentId) ? [[parsed.parentId, parsed] as const] : []
    }),
  )

  for (const reminder of reminders.values())
    await retryIfQueueRefused(() => notifyParentUnreported(agent, reminder, start)).catch(
      (error: unknown) => {
        logError('agent.thread.parent_notify_failed', error, {
          parent_session_id: reminder.parentId,
          session_id: sessionId,
        })
      },
    )
}

/** Nothing sends these again later. `send` must reuse its message id, so neither arrives twice. */
async function retryIfQueueRefused(send: () => Promise<void>): Promise<void> {
  try {
    await send()
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'conversation_queue_unavailable') throw error
    await Bun.sleep(QUEUE_RETRY_MS)
    await send()
  }
}

function threadReminderOf(
  m: Pick<PendingUserMessage, 'source' | 'metadata'>,
): { parentId: string; wokeMessageId: string } | undefined {
  const id = m.metadata?.sender.id

  if (m.source !== RESOURCE_SOURCE || !id?.startsWith(THREAD_REMINDER_PREFIX)) return
  const rest = id.slice(THREAD_REMINDER_PREFIX.length)
  const sep = rest.indexOf(':')

  if (sep <= 0 || sep === rest.length - 1) return

  return { parentId: rest.slice(0, sep), wokeMessageId: rest.slice(sep + 1) }
}

function agentSenderOf(message: WokeMessage) {
  if (message.source !== 'agent.thread' || message.metadata?.sender.type !== 'agent') return
  if (message.id.startsWith('task-report-')) return

  return message.metadata.sourceSessionId
}

async function remindUnreported(agent: AgentConversation, message: WokeMessage, start: StartTurn) {
  const { sessionId, userId, teamId } = agent
  const sender = agentSenderOf(message)

  if (!sender || !teamId) return
  const [woke, asker] = await Promise.all([
    agentMessages().findOne({ sessionId, userId, messageId: message.id }),
    agentConversations().findOne(
      { sessionId: sender },
      { projection: { archivedAt: 1, parentSessionId: 1 } },
    ),
  ])

  // An archived or gone sender has nobody to read it; a child Task's message needs no answer.
  if (!woke || !asker || asker.archivedAt || asker.parentSessionId === sessionId) return
  if (!(await askedBy(agent, sender)) || (await hasReported(agent, sender, woke))) return
  const { run } = await start(
    {
      userId,
      teamId,
      targetSessionId: sessionId,
      messageId: `thread-reminder-${sessionId}-${message.id}`,
      locale: agent.metadata?.locale ?? 'en-US',
    },
    agent,
    `Your last turn ended without sending anything to the agent whose message woke it (threadId ${sender}): your turn's own text is never shown to that agent. ` +
      'If that message handed you work, send it the result now, once: with report_task when it is your parent, otherwise with send_message_to_thread, or with channel_post in your Bot DM when it is another Bot. ' +
      'If you already sent it, or it was a report, an answer or an acknowledgement, end the turn without sending.',
    RESOURCE_SOURCE,
    systemSender(
      { kind: 'nuphos', subkind: `thread-reminder:${sender}:${message.id}` },
      'Nuphos',
      `/teams/${teamId}/agent/${sender}`,
    ),
  )

  run.catch((error: unknown) => {
    logError('agent.thread.remind_failed', error, { message_id: message.id, session_id: sessionId })
  })
}

async function notifyParentUnreported(
  agent: AgentConversation,
  { parentId, wokeMessageId }: { parentId: string; wokeMessageId: string },
  start: StartTurn,
) {
  const child = await agentConversations().findOne({ sessionId: agent.sessionId })

  if (!child || child.archivedAt || child.parentSessionId !== parentId || !child.teamId) return
  if (openInputRequests(child).length > 0) return
  const woke = await agentMessages().findOne({
    sessionId: child.sessionId,
    userId: child.userId,
    messageId: wokeMessageId,
  })

  if (!woke || (await hasReported(child, parentId, woke))) return
  const parent = await agentConversations().findOne({ sessionId: parentId })

  if (
    !parent ||
    parent.archivedAt ||
    parent.userId !== child.userId ||
    parent.teamId !== child.teamId
  )
    return
  const { run } = await start(
    {
      userId: parent.userId,
      teamId: parent.teamId,
      targetSessionId: parent.sessionId,
      messageId: `unreported-task-${child.sessionId}-${wokeMessageId}`,
      locale: parent.metadata?.locale ?? 'en-US',
    },
    parent,
    `Delegated Task ${child.sessionId} (${child.title}) finished without a recorded report_task report even after a reminder. ` +
      `Inspect its transcript with read_conversation (session_id: "${child.sessionId}") to see its result or error before taking next steps.`,
    RESOURCE_SOURCE,
    systemSender({ kind: 'nuphos' }, 'Nuphos', `/teams/${parent.teamId}/agent/${child.sessionId}`),
  )

  run.catch((error: unknown) => {
    logError('agent.thread.parent_notify_failed', error, {
      parent_session_id: parentId,
      session_id: child.sessionId,
    })
  })
}

/** Whether a TaskReport in DB or a non-error send_message_to_thread answered `sender` since `woke`. */
async function hasReported(
  agent: AgentConversation,
  sender: string,
  woke: { index: number; createdAt?: Date },
): Promise<boolean> {
  const report = await taskReports().findOne(
    {
      sessionId: agent.sessionId,
      parentSessionId: sender,
      deliveryError: { $exists: false },
      ...(woke.createdAt ? { createdAt: { $gte: woke.createdAt } } : {}),
    },
    { projection: { _id: 1 } },
  )

  if (report) return true
  const since = await agentMessages()
    .find({ sessionId: agent.sessionId, userId: agent.userId, index: { $gt: woke.index } })
    .toArray()

  return since.some((m) => m.parts.some((part) => sentToThread(part, sender)))
}

/** Whether `sender` asked this agent rather than answered it: the pair's first message was the sender's. */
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

/** Whether a stored part is a non-error send_message_to_thread to `threadId`. */
function sentToThread(part: unknown, threadId: string): boolean {
  if (!part || typeof part !== 'object') return false
  const record = part as Record<string, unknown>

  if (record.state === 'output-error') return false
  const name = toolNameOf(record) ?? ''

  return (
    name.endsWith('send_message_to_thread') &&
    (record.input as { threadId?: unknown } | undefined)?.threadId === threadId
  )
}
