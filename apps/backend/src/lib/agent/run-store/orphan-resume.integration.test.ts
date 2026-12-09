import { randomUUID } from 'node:crypto'

import { afterAll, describe, expect, test } from 'bun:test'
import Redis from 'ioredis'

import { useRedis } from '@/lib/test/doubles/redis'

// The run's guard, owner and buffer live in a real Redis, as in production; CI sets TEST_REDIS_URL.
const client = process.env.TEST_REDIS_URL ? new Redis(process.env.TEST_REDIS_URL) : null

useRedis({
  redisEnabled: () => Boolean(client),
  withRedis: (async (op: (redis: unknown) => unknown) => (client ? op(client) : null)) as never,
  getRedis: () => client,
})

const { mirrorAgentRunFrame, startAgentRunOwnership, streamAgentRunFromRedis } =
  await import('../run-store')
const { getActiveAgentRunForSession } = await import('./ownership')
const { cancellationKey, ownerKey } = await import('./shared')

afterAll(() => client?.disconnect())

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

describe.skipIf(!client)('releasing a run', () => {
  test('removes its owner, cancel request and guard together', async () => {
    const userId = `release-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()

    const release = startAgentRunOwnership(userId, sessionId, streamId, { heartbeatMs: 1e9 })

    await new Promise((resolve) => setTimeout(resolve, 100))
    await client?.set(cancellationKey(userId, streamId), '1')
    release()
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(await client?.exists(ownerKey(userId, streamId))).toBe(0)
    expect(await client?.exists(cancellationKey(userId, streamId))).toBe(0)
    expect(await getActiveAgentRunForSession(userId, sessionId)).toBeNull()
  })

  test('leaves the guard of a newer run in the same session', async () => {
    const userId = `release-newer-${randomUUID()}`
    const sessionId = 'session'
    const older = randomUUID()
    const newer = randomUUID()

    const release = startAgentRunOwnership(userId, sessionId, older, { heartbeatMs: 1e9 })
    const releaseNewer = startAgentRunOwnership(userId, sessionId, newer, { heartbeatMs: 1e9 })

    await new Promise((resolve) => setTimeout(resolve, 100))
    release()
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(await getActiveAgentRunForSession(userId, sessionId)).toMatchObject({ streamId: newer })
    releaseNewer()
  })
})
