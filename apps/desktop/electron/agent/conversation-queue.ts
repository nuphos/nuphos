import { openConversation } from '../vault/conversation.ts'
import { UNREADABLE } from '../vault/envelope.ts'

import { callJson, teamQuery } from './http.ts'

export type QueuedConversationMessage = {
  id: string
  source: string
  senderUserId: string
  mine: boolean
  text: string
  /** `text` says why it could not be opened on this device; it is not the message. */
  unreadable?: boolean
  receivedAt: string
  streamId?: string
}

/** The agent's usage limit holds the queue, until its reset when known. */
export type QueueHeld = { reason: 'usage_limit'; until?: string }

/** What waits in the session queue, in the order it runs. */
export async function listConversationQueue(
  sessionId: string,
  teamId?: string,
): Promise<{ messages: QueuedConversationMessage[]; held?: QueueHeld }> {
  const queue = await callJson<{ messages: QueuedConversationMessage[]; held?: QueueHeld }>(
    'GET',
    `/agent/conversations/${encodeURIComponent(sessionId)}/queue${teamQuery(teamId)}`,
  )

  const opened = await openConversation(teamId, sessionId, queue)
  const messages = opened.messages.map((message, index) =>
    message.text !== queue.messages[index]!.text && message.text.includes(UNREADABLE)
      ? { ...message, unreadable: true }
      : message,
  )

  return { ...opened, messages }
}

/** Run the sender's own waiting messages in this order, in the places they hold. */
export async function reorderQueue(
  sessionId: string,
  ids: string[],
  teamId?: string,
): Promise<{ ok: boolean }> {
  return callJson<{ ok: boolean }>(
    'PUT',
    `/agent/conversations/${encodeURIComponent(sessionId)}/queue/order${teamQuery(teamId)}`,
    { ids },
  )
}

/** Take a waiting message back from the session queue (sender only); 404 once it started. */
export async function unqueueMessage(
  sessionId: string,
  messageId: string,
  teamId?: string,
): Promise<{ ok: boolean; text: string }> {
  const taken = await callJson<{ ok: boolean; text: string }>(
    'DELETE',
    `/agent/conversations/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(messageId)}${teamQuery(teamId)}`,
  )

  return openConversation(teamId, sessionId, taken)
}
