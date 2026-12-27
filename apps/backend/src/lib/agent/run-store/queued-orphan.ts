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

/** Record that a stream is in preflight or handed to a parked turn to adopt, so
 *  a reader attaching before registration lands waits out the attach grace
 *  instead of failing fast as an orphan. */
export async function markAgentRunAdopting(
  userId: string,
  streamId: string,
  ttlSec = Math.ceil(RESUME_ATTACH_GRACE_MS / 1_000),
): Promise<void> {
  if (!redisEnabled()) return
  await withRedis((c) => c.set(adoptingKey(userId, streamId), '1', 'EX', ttlSec))
}

export async function clearAgentRunAdopting(userId: string, streamId: string): Promise<void> {
  if (!redisEnabled()) return
  await withRedis((c) => c.del(adoptingKey(userId, streamId)))
}

/** Advertise `(userId, streamId)` as adopting while a non-resume `/agent/chat`
 *  request runs its preflight, clearing the marker on exit unless `keep()` was
 *  called (the run registered or a parked preview wait took ownership). */
export async function withAdoptingStream<T>(
  userId: string,
  streamId: string,
  fn: (keep: () => void) => Promise<T>,
): Promise<T> {
  const state = { keep: false }

  await markAgentRunAdopting(userId, streamId)
  try {
    return await fn(() => {
      state.keep = true
    })
  } finally {
    if (!state.keep) await clearAgentRunAdopting(userId, streamId)
  }
}
