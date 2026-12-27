import { redisEnabled, withRedis } from '@/lib/redis'

import { listPendingUserMessages } from '../pending-queue'

import { adoptingKey, RESUME_ATTACH_GRACE_MS } from './shared'

import type { AgentRunStoreTrace } from './trace'

/** A send that waits in its session's queue has no run yet; the run ahead of it starts it. */
export async function isQueuedStream(trace?: AgentRunStoreTrace): Promise<boolean> {
  if (!trace?.sessionId) return false
  const queued = await listPendingUserMessages(trace.userId, trace.sessionId)

  return queued.some((message) => message.chat?.streamId === trace.streamId)
}

/** Record that a parked turn was handed this streamId to adopt, so a reader
 *  attaching before the owner replica's poll lands waits out the attach grace
 *  instead of failing fast as an orphan. */
export async function markAgentRunAdopting(
  userId: string,
  streamId: string,
  ttlSec = Math.ceil(RESUME_ATTACH_GRACE_MS / 1_000),
): Promise<void> {
  if (!redisEnabled()) return
  await withRedis((c) => c.set(adoptingKey(userId, streamId), '1', 'EX', ttlSec))
}
