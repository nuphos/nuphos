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

const {
  markAgentRunAdopting,
  mirrorAgentRunFrame,
  reserveActiveAgentRunForSession,
  startAgentRunOwnership,
  streamAgentRunFromRedis,
  withAdoptingStream,
} = await import('../run-store')
const { getActiveAgentRunForSession } = await import('./ownership')
const { adoptingKey, cancellationKey, ownerKey } = await import('./shared')

afterAll(() => client?.disconnect())

describe.skipIf(!client)('a send that waits in the session queue', () => {
  async function queuedSend(serverQueue: boolean, queuedAfterMs: number) {
    const { buildPendingUserMessage, enqueuePendingUserMessage } =
      await import('../pending-messages')
    const userId = `queued-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    const item = {
      ...buildPendingUserMessage({ renderedText: 'hi', source: 'app', actorUserId: userId }),
      chat: { streamId },
    } as never
    const response = await streamAgentRunFromRedis(
      userId,
      sessionId,
      streamId,
      0,
      { userId, sessionId, streamId },
      serverQueue,
    )

    await new Promise((resolve) => setTimeout(resolve, queuedAfterMs))
    await enqueuePendingUserMessage(userId, sessionId, item)

    return (await response!.text())
      .split('\n\n')
      .filter((frame) => frame.startsWith('data: '))
      .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>)
  }

  // A client that gave up on a slow send resumes before the server has queued it (#8235).
  test.each([0, 1_500])('tells a resume it is queued, %p ms after it attached', async (ms) => {
    const frames = await queuedSend(true, ms)

    expect(frames.map((frame) => frame.errorCode ?? frame.type)).toEqual([
      'message_queued',
      'atlas-stream-done',
    ])
  })

  test('ends cleanly for a phone that reads only an event stream', async () => {
    expect(await queuedSend(false, 0)).toEqual([{ type: 'atlas-stream-done' }])
  })
})

function parseSseFrames(text: string): Record<string, unknown>[] {
  return text
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>)
}

describe.skipIf(!client)('a preview-wait continuation waiting to be adopted', () => {
  test('waits past the orphan-probe window when marked adopting and attaches once registered', async () => {
    const userId = `adopting-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()

    await markAgentRunAdopting(userId, sessionId, streamId)
    const response = await streamAgentRunFromRedis(userId, sessionId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })

    let release: (() => void) | undefined
    const registerTimer = setTimeout(() => {
      release = startAgentRunOwnership(userId, sessionId, streamId, { heartbeatMs: 1e9 })
      mirrorAgentRunFrame(
        userId,
        sessionId,
        streamId,
        `data: ${JSON.stringify({ type: 'text-delta', delta: 'continued' })}\n\n`,
      )
      mirrorAgentRunFrame(
        userId,
        sessionId,
        streamId,
        `data: ${JSON.stringify({ type: 'atlas-stream-done' })}\n\n`,
      )
    }, 2_700)

    try {
      const frames = parseSseFrames(await response!.text())

      expect(frames.some((frame) => frame.errorCode === 'stream_unresumable')).toBe(false)
      expect(frames).toEqual([
        { type: 'text-delta', delta: 'continued' },
        { type: 'atlas-stream-done' },
      ])
    } finally {
      clearTimeout(registerTimer)
      release?.()
    }
  }, 15_000)

  test('still fails fast as an orphan when a stream was never marked adopting', async () => {
    const userId = `orphan-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    const startedAt = Date.now()

    const response = await streamAgentRunFromRedis(userId, sessionId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })
    const frames = parseSseFrames(await response!.text())
    const elapsedMs = Date.now() - startedAt

    expect(elapsedMs).toBeLessThan(4_000)
    expect(frames.map((frame) => frame.errorCode ?? frame.type)).toEqual([
      'stream_unresumable',
      'atlas-stream-done',
    ])
  }, 15_000)

  test('answered but never adopted fails within ~7.5s instead of waiting out the 30s grace', async () => {
    const userId = `unadopted-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    const startedAt = Date.now()

    await markAgentRunAdopting(userId, sessionId, streamId)
    const response = await streamAgentRunFromRedis(userId, sessionId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })
    const frames = parseSseFrames(await response!.text())
    const elapsedMs = Date.now() - startedAt

    expect(elapsedMs).toBeGreaterThanOrEqual(4_000)
    expect(elapsedMs).toBeLessThan(10_000)
    expect(frames.map((frame) => frame.errorCode ?? frame.type)).toEqual([
      'stream_unresumable',
      'atlas-stream-done',
    ])
  }, 15_000)

  test('waits for a parked turn that adopts late, as long as it holds its session claim', async () => {
    const userId = `late-adopt-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    const releaseClaim = await reserveActiveAgentRunForSession(userId, sessionId, randomUUID())

    await markAgentRunAdopting(userId, sessionId, streamId)
    const response = await streamAgentRunFromRedis(userId, sessionId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })

    let release: (() => void) | undefined
    const registerTimer = setTimeout(() => {
      release = startAgentRunOwnership(userId, sessionId, streamId, { heartbeatMs: 1e9 })
      mirrorAgentRunFrame(
        userId,
        sessionId,
        streamId,
        `data: ${JSON.stringify({ type: 'atlas-stream-done' })}\n\n`,
      )
    }, 9_000)

    try {
      expect(parseSseFrames(await response!.text())).toEqual([{ type: 'atlas-stream-done' }])
    } finally {
      clearTimeout(registerTimer)
      release?.()
      await releaseClaim?.()
    }
  }, 20_000)

  test('fails fast once the parked turn ends, even if a new turn claims the session', async () => {
    const userId = `ended-turn-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    const releaseClaim = await reserveActiveAgentRunForSession(userId, sessionId, randomUUID())
    const startedAt = Date.now()

    await markAgentRunAdopting(userId, sessionId, streamId)
    const response = await streamAgentRunFromRedis(userId, sessionId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })

    await new Promise((resolve) => setTimeout(resolve, 1_000))
    await releaseClaim?.()
    const releaseNext = await reserveActiveAgentRunForSession(userId, sessionId, randomUUID())

    try {
      const frames = parseSseFrames(await response!.text())

      expect(Date.now() - startedAt).toBeLessThan(10_000)
      expect(frames.map((frame) => frame.errorCode ?? frame.type)).toEqual([
        'stream_unresumable',
        'atlas-stream-done',
      ])
      expect(releaseNext).not.toBeNull()
    } finally {
      await releaseNext?.()
    }
  }, 15_000)

  test('holds a slow POST preflight past 2.5s and attaches once the run registers', async () => {
    const userId = `slow-preflight-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    let release: (() => void) | undefined

    const preflight = withAdoptingStream(userId, streamId, async (keep) => {
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      release = startAgentRunOwnership(userId, sessionId, streamId, { heartbeatMs: 1e9 })
      mirrorAgentRunFrame(
        userId,
        sessionId,
        streamId,
        `data: ${JSON.stringify({ type: 'text-delta', delta: 'after-slow-preflight' })}\n\n`,
      )
      mirrorAgentRunFrame(
        userId,
        sessionId,
        streamId,
        `data: ${JSON.stringify({ type: 'atlas-stream-done' })}\n\n`,
      )
      keep()
    })

    await new Promise((resolve) => setTimeout(resolve, 50))
    const response = await streamAgentRunFromRedis(userId, sessionId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })

    try {
      await preflight
      const frames = parseSseFrames(await response!.text())

      expect(frames.some((frame) => frame.errorCode === 'stream_unresumable')).toBe(false)
      expect(frames).toEqual([
        { type: 'text-delta', delta: 'after-slow-preflight' },
        { type: 'atlas-stream-done' },
      ])
    } finally {
      release?.()
    }
  }, 15_000)

  test('waits while a slow POST preflight is in flight, and fails fast if preflight aborts', async () => {
    const userId = `preflight-${randomUUID()}`
    const sessionId = 'session'
    const streamId = randomUUID()
    const startedAt = Date.now()

    const preflight = withAdoptingStream(userId, streamId, async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      throw new Error('preflight failed')
    }).catch(() => {})

    await new Promise((resolve) => setTimeout(resolve, 50))
    const response = await streamAgentRunFromRedis(userId, sessionId, streamId, 0, {
      userId,
      sessionId,
      streamId,
    })

    await preflight
    const frames = parseSseFrames(await response!.text())
    const elapsedMs = Date.now() - startedAt

    expect(elapsedMs).toBeLessThan(4_500)
    expect(frames.map((frame) => frame.errorCode ?? frame.type)).toEqual([
      'stream_unresumable',
      'atlas-stream-done',
    ])
  }, 15_000)

  test('a second withAdoptingStream for the same stream id cannot delete a marker kept by the first', async () => {
    const userId = `concurrent-${randomUUID()}`
    const streamId = randomUUID()

    await withAdoptingStream(userId, streamId, (keep) => {
      keep()

      return Promise.resolve()
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await client?.exists(adoptingKey(userId, streamId))).toBe(1)

    await withAdoptingStream(userId, streamId, () => Promise.resolve())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await client?.exists(adoptingKey(userId, streamId))).toBe(1)
  })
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
