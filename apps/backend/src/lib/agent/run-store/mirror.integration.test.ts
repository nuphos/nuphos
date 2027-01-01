import { randomUUID } from 'node:crypto'
import { connect, createServer } from 'node:net'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { config } from '@/config'
import { useObservability } from '@/lib/test/doubles/observability'

// A real Redis through the real client, so the op timeout and the reconnect are
// ioredis' own; CI sets TEST_REDIS_URL.
const url = process.env.TEST_REDIS_URL

const failures: string[] = []

useObservability({
  logEvent: (_level, event) => {
    if (event === 'redis.operation.failed') failures.push(event)
  },
})

const { closeRedis, getRedis } = await import('@/lib/redis')
const { mirrorAgentRunFrame } = await import('./mirror')

/** Bytes of commands Redis still gets before the next connection is cut; null: none. */
let cutAfter: number | null = null
/** Redis runs the next commands, but the connection closes before their replies arrive. */
let loseReplies = false

// Stands between the client and Redis so that a connection can be dropped mid-burst.
const proxy = createServer((client) => {
  const target = new URL(url ?? '')
  const server = connect(Number(target.port || 6379), target.hostname)
  let cutting = false

  client.on('data', (data) => {
    if (cutting) return
    cutting = cutAfter !== null
    server.write(cutAfter === null ? data : Buffer.from(data).subarray(0, cutAfter))
    cutAfter = null
  })
  server.on('data', (data) => {
    if (loseReplies) {
      loseReplies = false
      client.destroy()

      return
    }
    client.write(data)
    // The replies to what got through arrive, then the connection closes.
    if (cutting) setTimeout(() => client.destroy(), 50)
  })
  client.on('close', () => server.destroy())
  client.on('error', () => server.destroy())
  server.on('error', () => client.destroy())
})

const frame = (data: Record<string, unknown>) => `data: ${JSON.stringify(data)}\n\n`
const burst = [
  ...Array.from({ length: 500 }, (_, i) => frame({ type: 'text-delta', i })),
  frame({ type: 'atlas-stream-done' }),
]

/** The stream's frames once it has as many as were mirrored, or what it has after 5s. */
async function stored(userId: string, streamId: string): Promise<string[]> {
  const deadline = Date.now() + 5_000
  let entries: string[] = []

  while (entries.length < burst.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    const rows = await getRedis().xrange(`atlas:agentrun:${userId}:${streamId}`, '-', '+')

    entries = rows.map(([, fields]) => fields[1] ?? '')
  }

  return entries
}

describe.skipIf(!url)('a burst of mirrored run frames', () => {
  const saved = { ...config.redis }

  beforeAll(async () => {
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const { port } = proxy.address() as { port: number }
    const database = new URL(url ?? '').pathname

    await closeRedis()
    Object.assign(config.redis, {
      enabled: true,
      url: `redis://127.0.0.1:${String(port)}${database}`,
      sentinels: [],
    })
    await getRedis().ping()
  })

  afterAll(async () => {
    await closeRedis()
    Object.assign(config.redis, saved)
    proxy.close()
  })

  test('logs at most one failure when the event loop stalls past the op timeout', async () => {
    const userId = `mirror-stall-${randomUUID()}`

    failures.length = 0
    for (const f of burst) mirrorAgentRunFrame(userId, 'session', 'run', f)
    await new Promise((resolve) => setImmediate(resolve))
    const until = Date.now() + config.redis.opTimeoutMs + 100

    while (Date.now() < until);

    expect(await stored(userId, 'run')).toEqual(burst)
    expect(failures.length).toBeLessThanOrEqual(1)
  }, 15_000)

  test('keeps the conversation of each frame sent together', async () => {
    const userId = `mirror-shared-${randomUUID()}`

    mirrorAgentRunFrame(userId, 'first-chat', 'run', burst[0]!)
    mirrorAgentRunFrame(userId, 'second-chat', 'run', burst[1]!)
    await new Promise((resolve) => setImmediate(resolve))
    const rows = await getRedis().xrange(`atlas:agentrun:${userId}:run`, '-', '+')

    expect(rows.map(([, fields]) => fields)).toEqual([
      ['f', burst[0]!, 's', 'first-chat'],
      ['f', burst[1]!, 's', 'second-chat'],
    ])
  })

  test('stores every frame when the connection closes partway through', async () => {
    const userId = `mirror-drop-${randomUUID()}`

    cutAfter = 5_000
    for (const f of burst) mirrorAgentRunFrame(userId, 'session', 'run', f)

    expect(await stored(userId, 'run')).toEqual(burst)
    expect(cutAfter).toBeNull()
  }, 15_000)

  // A resume skips by frame count, so a frame stored twice replays old output (#9520).
  test('stores each frame once when replies are lost and the commands are resent', async () => {
    const userId = `mirror-resend-${randomUUID()}`

    loseReplies = true
    for (const f of burst.slice(0, 400)) mirrorAgentRunFrame(userId, 'session', 'run', f)
    await new Promise((resolve) => setImmediate(resolve))
    for (const f of burst.slice(400)) mirrorAgentRunFrame(userId, 'session', 'run', f)

    expect(await stored(userId, 'run')).toEqual(burst)
    expect(loseReplies).toBeFalse()
  }, 15_000)
})
