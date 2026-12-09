import { listPendingUserMessages } from '../pending-queue'

import type { AgentRunStoreTrace } from './trace'

/** A send that waits in its session's queue has no run yet; the run ahead of it starts it. */
export async function isQueuedStream(trace?: AgentRunStoreTrace): Promise<boolean> {
  if (!trace?.sessionId) return false
  const queued = await listPendingUserMessages(trace.userId, trace.sessionId)

  return queued.some((message) => message.chat?.streamId === trace.streamId)
}
