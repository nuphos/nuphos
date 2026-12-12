import { agentConversations } from './shared'

import type { AgentConversation } from './shared'
import type { Filter } from 'mongodb'

/** What became of a request after it left the list, so a link to it still reads. */
export type ClosedInputRequest = {
  id: string
  question: string
  /** A dismissal reads as answered: the owner closed it. */
  outcome: 'answered' | 'withdrawn'
}

/** The latest closed requests a conversation keeps; older links read as unavailable. */
const CLOSED_KEPT = 50

/** Takes a request off the list and keeps what became of it; false when it was not on it. */
export async function closeInputRequest(
  filter: Filter<AgentConversation>,
  id: string,
  outcome: ClosedInputRequest['outcome'],
): Promise<boolean> {
  const open = await agentConversations().findOne(filter, { projection: { inputRequests: 1 } })
  const request = open?.inputRequests?.find((entry) => entry.id === id)

  if (!request) return false
  const closed: ClosedInputRequest = { id, question: request.question, outcome }
  const result = await agentConversations().updateOne(filter, {
    $pull: { inputRequests: { id } },
    $push: { closedInputRequests: { $each: [closed], $slice: -CLOSED_KEPT } },
  })

  return result.matchedCount > 0
}
