import { randomUUID } from 'node:crypto'

import { afterAll, describe, expect, test } from 'bun:test'
import Redis from 'ioredis'

import { useRedis } from '@/lib/test/doubles/redis'

// The run's guard, owner and buffer live in a real Redis, as in production; CI sets TEST_REDIS_URL.
const client = process.env.TEST_REDIS_URL ? new Redis(process.env.TEST_REDIS_URL) : null

useRedis({
  redisEnabled: () => Boolean(client),
  withRedis: (async (op: (redis: unknown) => unknown) => (client ? op(client) : null)) as never,
  getRedis: (() => client) as never,
})

const { startAgentRunOwnership, streamAgentRunFromRedis } = await import('../run-store')
const { getActiveAgentRunForSession } = await import('./ownership')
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
