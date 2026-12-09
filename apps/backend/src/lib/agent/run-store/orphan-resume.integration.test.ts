import { randomUUID } from 'node:crypto'

import { afterAll, describe, expect, test } from 'bun:test'
import Redis from 'ioredis'

import { useRedis } from '@/lib/test/doubles/redis'

// The run's guard, owner and buffer live in a real Redis, as in production; CI sets TEST_REDIS_URL.
const client = process.env.TEST_REDIS_URL ? new Redis(process.env.TEST_REDIS_URL) : null

useRedis({
  redisEnabled: () => Boolean(client),
  withRedis: (async (op: (redis: unknown) => unknown) => (client ? op(client) : null)) as never,
  getRedis: (() => client),
})

const { mirrorAgentRunFrame, startAgentRunOwnership, streamAgentRunFromRedis } =
  await import('../run-store')
const { getActiveAgentRunForSession, sweepAbandonedGuard } = await import('./ownership')
const { ownerKey } = await import('./shared')

afterAll(() => client?.disconnect())

describe.skipIf(!client)('a run whose replica died before its first frame', () => {
  test('stops being listed once a resume finds it has no stream and no owner', async () => {
    const userId = `orphan-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()

    // One heartbeat, then the replica is gone: the guard stays, the owner lease lapses.
    startAgentRunOwnership(userId, sessionId, streamId, { heartbeatMs: 1e9 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await client?.del(ownerKey(userId, streamId))
    expect(await getActiveAgentRunForSession(userId, sessionId)).toMatchObject({ streamId })

    const response = await streamAgentRunFromRedis(userId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })

    expect(await response?.text()).toContain('stream_unresumable')
    // Clients attach to whatever the session lists, so a listed orphan is attached again.
    expect(await getActiveAgentRunForSession(userId, sessionId)).toBeNull()
  }, 15_000)
})

describe.skipIf(!client)('a send that waits in the session queue', () => {
  test('is waited for, not declared an orphan, and attaches once its turn starts', async () => {
    const { buildPendingUserMessage, enqueuePendingUserMessage } =
      await import('../pending-messages')
    const userId = `queued-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    const item = {
      ...buildPendingUserMessage({ renderedText: 'hi', source: 'app', actorUserId: userId }),
      chat: { streamId },
    } as never

    await enqueuePendingUserMessage(userId, sessionId, item)
    const response = await streamAgentRunFromRedis(userId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })
    const body = response?.text()

    // Longer than the orphan probes take (6 x 500ms); the turn then starts and mirrors a frame.
    await new Promise((resolve) => setTimeout(resolve, 4_000))
    startAgentRunOwnership(userId, sessionId, streamId, { heartbeatMs: 1e9 })
    mirrorAgentRunFrame(
      userId,
      streamId,
      `data: ${JSON.stringify({ type: 'atlas-stream-done' })}\n\n`,
    )

    expect(await body).not.toContain('stream_unresumable')
  }, 20_000)
})

describe.skipIf(!client)('the guard sweep a resume triggers', () => {
  test('never drops the guard of a live run or of a newer run', async () => {
    const userId = `live-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()

    startAgentRunOwnership(userId, sessionId, streamId, { heartbeatMs: 1e9 })
    await new Promise((resolve) => setTimeout(resolve, 100))

    const ttl = 90_000

    // The owner lease is held: a failover-era sweep still cannot drop the guard.
    expect(await sweepAbandonedGuard(userId, sessionId, streamId, ttl)).toBe(false)
    // The owner is gone, but the guard names another run than the one swept.
    await client?.del(ownerKey(userId, streamId))
    expect(await sweepAbandonedGuard(userId, sessionId, randomUUID(), ttl)).toBe(false)
    expect(await getActiveAgentRunForSession(userId, sessionId)).toMatchObject({ streamId })
  })
})
