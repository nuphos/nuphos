import { randomUUID } from 'node:crypto'

import { redisEnabled, withRedis } from '@/lib/redis'

import { listPendingUserMessages } from '../pending-queue'

import { activeRunReservationKey, ADOPTING_KEY_SUFFIX, adoptingKey } from './shared'

import type { Redis } from 'ioredis'
import type { AgentRunStoreTrace } from './trace'

/** Bound for how long a non-resume `/agent/chat` preflight may advertise `:adopting`. */
export const PREFLIGHT_ADOPTING_TTL_SEC = 15
/** How long a resolved preview-wait handoff outlives its parked turn's last seen session claim. */
export const PREVIEW_ADOPTING_TTL_SEC = 4

const RELEASE_ADOPTING_LUA = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`

/** A send that waits in its session's queue has no run yet; the run ahead of it starts it. */
export async function isQueuedStream(trace?: AgentRunStoreTrace): Promise<boolean> {
  if (!trace?.sessionId) return false
  const queued = await listPendingUserMessages(trace.userId, trace.sessionId)

  return queued.some((message) => message.chat?.streamId === trace.streamId)
}

/** Record that a stream is handed to a parked turn to adopt. The marker names the turn by its
 *  session claim, so `isAdopting` holds it for as long as that turn lives and no longer. */
export async function markAgentRunAdopting(
  userId: string,
  sessionId: string,
  streamId: string,
): Promise<void> {
  if (!redisEnabled()) return
  await withRedis(async (c) => {
    const claim = await c.get(activeRunReservationKey(userId, sessionId))

    return c.set(
      adoptingKey(userId, streamId),
      claim ?? randomUUID(),
      'EX',
      PREVIEW_ADOPTING_TTL_SEC,
    )
  })
}

/** Whether a send or a parked turn may still register the stream under `key`. */
export async function isAdopting(
  c: Redis,
  key: string,
  trace?: AgentRunStoreTrace,
): Promise<boolean> {
  const aKey = `${key}${ADOPTING_KEY_SUFFIX}`
  const [marker, claim] = await Promise.all([
    c.get(aKey),
    trace?.sessionId ? c.get(activeRunReservationKey(trace.userId, trace.sessionId)) : null,
  ])

  // The turn that was handed the stream still runs, so its replica can yet adopt it (#8518).
  if (marker && marker === claim) await c.expire(aKey, PREVIEW_ADOPTING_TTL_SEC)

  return Boolean(marker)
}

async function clearAgentRunAdopting(
  userId: string,
  streamId: string,
  token: string,
): Promise<void> {
  if (!redisEnabled()) return
  await withRedis((c) => c.eval(RELEASE_ADOPTING_LUA, 1, adoptingKey(userId, streamId), token))
}

/** Advertise `(userId, streamId)` as adopting while a non-resume `/agent/chat`
 *  request runs its preflight, clearing only its own marker on exit unless
 *  `keep()` was called (the run registered or a parked preview wait took ownership).
 *  Both Redis ops are best-effort and never awaited on the request critical path
 *  so a stalled Redis adds zero latency to ordinary, queued, or refused sends. */
export async function withAdoptingStream<T>(
  userId: string,
  streamId: string,
  fn: (keep: () => void) => Promise<T>,
): Promise<T> {
  const state = { keep: false }
  const token = randomUUID()
  const acquired = redisEnabled()
    ? withRedis((c) =>
        c.set(adoptingKey(userId, streamId), token, 'EX', PREFLIGHT_ADOPTING_TTL_SEC, 'NX'),
      ).then((reply) => reply === 'OK')
    : null

  try {
    return await fn(() => {
      state.keep = true
    })
  } finally {
    if (acquired && !state.keep) {
      // Chain onto `acquired` so a fast refusal never races ahead of SET NX.
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      acquired.then((ok) => (ok ? clearAgentRunAdopting(userId, streamId, token) : null))
    }
  }
}
