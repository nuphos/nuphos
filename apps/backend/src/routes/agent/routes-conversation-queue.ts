// The session queue, as the people in a conversation see it: what waits to
// run, in order. Only a message's sender can take it back or move it.

import { getReadableConversation } from '@/lib/agent/db'
import { TRANSCRIPT_SOURCES } from '@/lib/agent/pending-message-types'
import { removePendingUserMessage } from '@/lib/agent/pending-messages'
import { listPendingUserMessages } from '@/lib/agent/pending-queue'
import { reorderPendingUserMessages } from '@/lib/agent/pending-reorder'
import { activeRunForSession } from '@/lib/agent/run-admission'
import { AppError } from '@/lib/errors'
import { z } from 'zod'

import { parseWithSchema } from './api-route'
import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

import type { PendingUserMessage } from '@/lib/agent/pending-message-types'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

async function readableConversation(c: Context<{ Variables: AuthVariables }>) {
  const userId = c.get('userId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(c.req.param('sessionId') ?? '', userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')

  return { userId, conversation }
}

const inTranscript = (message: PendingUserMessage) =>
  (TRANSCRIPT_SOURCES as readonly string[]).includes(message.source)

export async function queued(conversation: { userId: string; sessionId: string }) {
  return (await listPendingUserMessages(conversation.userId, conversation.sessionId)).filter(
    inTranscript,
  )
}

/** The usage limit holding the queue: its reset only when known, and none once it has passed. */
export function usageHeld(head: PendingUserMessage | undefined) {
  const hold = head?.usageHold
  const until = hold?.until

  if (!hold || (until && Date.parse(until) <= Date.now())) return undefined

  return { reason: 'usage_limit' as const, ...(until ? { until } : {}) }
}

agent.get('/conversations/:sessionId/queue', async (c) => {
  const { userId, conversation } = await readableConversation(c)
  const owner = conversation.userId
  const queue = await listPendingUserMessages(conversation.userId, conversation.sessionId)
  const held = usageHeld(queue[0])

  return c.json({
    ...(held ? { held } : {}),
    messages: queue.filter(inTranscript).map((message) => ({
      id: message.id,
      source: message.source,
      senderUserId: message.actorUserId ?? owner,
      mine: message.source === 'app' && (message.actorUserId ?? owner) === userId,
      text: message.renderedText,
      receivedAt: message.receivedAt,
      ...(message.metadata ? { metadata: message.metadata } : {}),
      ...(message.chat ? { streamId: message.chat.streamId } : {}),
    })),
  })
})

const TAKEABLE = new Set(['app', 'mcp'])

/** A message sent through the app or an MCP client is its sender's to take back or move. */
const sentBy = (message: PendingUserMessage, owner: string, userId: string) =>
  TAKEABLE.has(message.source) && (message.actorUserId ?? owner) === userId

/** The sender's own waiting message, still queued. */
export async function ownQueued(
  conversation: { userId: string; sessionId: string },
  userId: string,
  messageId: string,
) {
  const message = (await queued(conversation)).find((entry) => entry.id === messageId)

  if (!message) throw new AppError(404, 'not_found', 'This message is no longer waiting')
  if (!sentBy(message, conversation.userId, userId))
    throw new AppError(403, 'not_sender', 'Only the person who sent a message can take it back')

  return message
}

/** Takes the sender's own waiting message off the queue, so nothing else can run it. */
export async function takeOwnQueued(
  conversation: { userId: string; sessionId: string },
  userId: string,
  messageId: string,
) {
  const message = await ownQueued(conversation, userId, messageId)
  const removed = await removePendingUserMessage(
    conversation.userId,
    conversation.sessionId,
    messageId,
  )

  if (!removed) throw new AppError(404, 'not_found', 'This message is no longer waiting')

  return message
}

agent.delete('/conversations/:sessionId/queue/:messageId', async (c) => {
  const { userId, conversation } = await readableConversation(c)
  const message = await takeOwnQueued(conversation, userId, c.req.param('messageId'))

  return c.json({
    ok: true,
    text: message.renderedText,
    ...(message.chat ? { message: message.chat.message } : {}),
  })
})

const queueOrder = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length, 'ids must not repeat'),
})

// The sender runs their own waiting messages in another order. They swap the
// places they hold, so no one else's message moves.
agent.put('/conversations/:sessionId/queue/order', async (c) => {
  const { userId, conversation } = await readableConversation(c)
  const { ids } = parseWithSchema(queueOrder, await c.req.json().catch(() => null), 'invalid_body')
  const waiting = new Map((await queued(conversation)).map((message) => [message.id, message]))
  const messages = ids.map((id) => waiting.get(id))

  if (!messages.every((message) => message !== undefined))
    throw new AppError(404, 'not_found', 'This message is no longer waiting')
  if (!messages.every((message) => sentBy(message, conversation.userId, userId)))
    throw new AppError(403, 'not_sender', 'Only the person who sent a message can move it')
  // A queued send stays listed while its turn runs; that one has started.
  const running = await activeRunForSession(conversation.userId, conversation.sessionId)

  if (running && messages.some((message) => message.chat?.streamId === running.streamId))
    throw new AppError(409, 'started', 'This message has already started')
  if (!(await reorderPendingUserMessages(conversation.userId, conversation.sessionId, ids)))
    throw new AppError(404, 'not_found', 'This message is no longer waiting')

  return c.json({ ok: true })
})
