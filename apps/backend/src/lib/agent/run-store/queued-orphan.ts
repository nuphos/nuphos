import { listPendingUserMessages } from '../pending-queue'

import { sweepAbandonedGuard } from './ownership'
import { ACTIVE_RUN_TTL_SEC } from './shared'

import type { AgentRunStoreTrace } from './trace'

/** A send that waits in its session's queue has no run yet; the run ahead of it starts it. */
export async function isQueuedStream(trace?: AgentRunStoreTrace): Promise<boolean> {
  if (!trace?.sessionId) return false
  const queued = await listPendingUserMessages(trace.userId, trace.sessionId)

  return queued.some((message) => message.chat?.streamId === trace.streamId)
}

/**
 * The session's guard still names a run whose resume just proved it has no stream and no owner,
 * so every client that lists the session would attach to it again: drop the guard.
 */
export async function dropOrphanGuard(trace?: AgentRunStoreTrace): Promise<void> {
  if (!trace?.sessionId) return
  await sweepAbandonedGuard(
    trace.userId,
    trace.sessionId,
    trace.streamId,
    ACTIVE_RUN_TTL_SEC * 1_000,
  )
}
