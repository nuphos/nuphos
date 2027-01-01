// The records that hold what a team wrote, each with the words its apps seal (nuphos/nuphos#7151).

import { ObjectId } from 'mongodb'

import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { reminders } from '@/lib/agent/reminders'
import { taskReports } from '@/lib/agent/task-reports'
import { todos } from '@/lib/agent/todos'
import { conversationWords, listedWords, messageWords, unsealed } from '@/lib/older-words'

import type { AgentConversation, AgentMessage } from '@/lib/agent/db/shared'
import type { Reminder } from '@/lib/agent/reminders'
import type { TaskReport } from '@/lib/agent/task-reports'
import type { Todo } from '@/lib/agent/todos'
import type { WithId } from 'mongodb'

export type Owner = { teamId: string; userId: string }
export type Source = {
  id: string
  /** The conversation its words are sealed for. */
  sealFor: string
  sessionId: string
  /** A message's place in its conversation. */
  index?: number
  /** Its texts that are not sealed, in the record's order. */
  words: string[]
}

const sources = {
  conversation: (conversation: AgentConversation): Source => ({
    id: `conversation:${conversation.sessionId}`,
    sealFor: conversation.sessionId,
    sessionId: conversation.sessionId,
    words: unsealed(conversationWords(conversation)),
  }),
  /** The last report of a Task, which its conversation keeps and its parent shows. */
  latestReport: ({ sessionId, parentSessionId, taskReport }: AgentConversation): Source => ({
    id: `latestReport:${sessionId}`,
    sealFor: parentSessionId ?? sessionId,
    sessionId,
    words: unsealed(listedWords({ summary: taskReport?.summary, data: taskReport?.data })),
  }),
  todo: ({ _id, taskId, title }: Todo): Source => ({
    id: `todo:${_id.toHexString()}`,
    sealFor: taskId,
    sessionId: taskId,
    words: unsealed(listedWords({ title })),
  }),
  reminder: ({ _id, sessionId, text }: Reminder): Source => ({
    id: `reminder:${_id.toHexString()}`,
    sealFor: sessionId,
    sessionId,
    words: unsealed(listedWords({ text })),
  }),
  report: ({ _id, sessionId, parentSessionId, summary, data }: TaskReport): Source => ({
    id: `report:${_id}`,
    sealFor: parentSessionId,
    sessionId,
    words: unsealed(listedWords({ summary, data })),
  }),
  message: (message: WithId<AgentMessage>): Source => ({
    id: `message:${message._id.toHexString()}`,
    sealFor: message.sessionId,
    sessionId: message.sessionId,
    index: message.index,
    words: unsealed(messageWords(message)),
  }),
}

/** What of a conversation was written before `since`: its messages last, and from `index` on. */
export async function* sourcesOf(
  conversation: AgentConversation,
  owner: Owner,
  since: Date,
  index: number,
): AsyncGenerator<Source> {
  const { sessionId } = conversation
  const older = { ...owner, createdAt: { $lt: since } }

  yield sources.conversation(conversation)
  yield sources.latestReport(conversation)
  for await (const todo of todos().find({ ...older, taskId: sessionId })) yield sources.todo(todo)
  for await (const one of reminders().find({ ...older, sessionId })) yield sources.reminder(one)
  for await (const one of taskReports().find({ ...older, sessionId })) yield sources.report(one)
  for await (const message of agentMessages()
    .find({ sessionId, index: { $gte: index }, createdAt: older.createdAt })
    .sort({ index: 1 }))
    yield sources.message(message)
}

/** The record an app names, when it is this member's. */
export async function sourceOf(id: string, owner: Owner): Promise<Source | undefined> {
  // A report's own id has a colon too.
  const [, kind, key = ''] = /^(\w+):(.*)$/.exec(id) ?? []

  if (kind === 'conversation' || kind === 'latestReport') {
    const conversation = await agentConversations().findOne({ sessionId: key, ...owner })

    return conversation ? sources[kind](conversation) : undefined
  }
  if (kind === 'report') {
    const report = await taskReports().findOne({ _id: key, ...owner })

    return report ? sources.report(report) : undefined
  }
  if (!ObjectId.isValid(key)) return undefined
  const _id = new ObjectId(key)

  if (kind === 'todo') {
    const todo = await todos().findOne({ _id, ...owner })

    return todo ? sources.todo(todo) : undefined
  }
  if (kind === 'reminder') {
    const reminder = await reminders().findOne({ _id, ...owner })

    return reminder ? sources.reminder(reminder) : undefined
  }
  const message = kind === 'message' ? await agentMessages().findOne({ _id }) : undefined
  const own =
    message && (await agentConversations().findOne({ sessionId: message.sessionId, ...owner }))

  return own ? sources.message(message) : undefined
}
