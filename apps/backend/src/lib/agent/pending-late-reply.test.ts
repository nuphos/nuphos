// A Redis reply that arrives after `opTimeoutMs` must not change what the queue
// holds. Needs a real Redis (CI sets TEST_REDIS_URL; the backend reaches it through the
// delaying proxy below); skipped without one.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import net from 'node:net'

const REDIS_URL = process.env.TEST_REDIS_URL ?? ''
const UPSTREAM = REDIS_URL ? new URL(REDIS_URL) : null
const DELAY_MS = 800
// The next request containing this command word gets its reply (and what follows) 800 ms late.
let lateCommand = ''
// The next one runs on Redis, and the connection closes before its reply arrives.
let lostCommand = ''
// Runs after a lost command took effect, before the client sees its connection close.
let beforeClose: () => Promise<unknown> = () => Promise.resolve()
// Replies the proxy held back: a test that reached no proxy proves nothing.
let delayed = 0
let proxy: net.Server | undefined
let saved: { url: string | undefined; enabled: boolean } = { url: undefined, enabled: false }

beforeAll(async () => {
  if (!UPSTREAM) return

  proxy = net.createServer((client) => {
    let due = 0
    let losing = false
    let written = Promise.resolve()

    const up = net.connect(Number(UPSTREAM.port || 6379), UPSTREAM.hostname)

    client.on('data', (d) => {
      if (lateCommand && d.toString().toUpperCase().includes(lateCommand)) {
        lateCommand = ''
        delayed++
        due = Date.now() + DELAY_MS
      }
      if (lostCommand && d.toString().toUpperCase().includes(lostCommand)) {
        lostCommand = ''
        losing = true
        delayed++
      }
      up.write(d)
    })

    // Replies stay in order: once one is late, everything after it waits behind it.
    up.on('data', (d) => {
      if (losing) {
        losing = false
        void beforeClose().then(() => client.destroy())

        return
      }
      written = written
        .then(() => new Promise((r) => setTimeout(r, Math.max(0, due - Date.now()))))
        .then(() => {
          client.write(d)
        })
    })
    client.on('error', () => up.destroy())
    up.on('error', () => client.destroy())
    client.on('close', () => up.destroy())
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  // The config and the client are made once per process: point both at the proxy now.
  const { config } = await import('@/config')
  const { closeRedis } = await import('@/lib/redis')

  saved = { url: config.redis.url, enabled: config.redis.enabled }
  await closeRedis()
  config.redis.url = `redis://127.0.0.1:${(proxy.address() as net.AddressInfo).port}${UPSTREAM.pathname}`
  config.redis.enabled = true
})
afterAll(async () => {
  const { config } = await import('@/config')
  const { closeRedis } = await import('@/lib/redis')

  await closeRedis()
  Object.assign(config.redis, saved)
  proxy?.close()
})
// Let the late reply of one test land before the next one starts.
afterEach(async () => {
  lateCommand = ''
  beforeClose = () => Promise.resolve()
  expect(delayed).toBeGreaterThan(0)
  delayed = 0
  await new Promise((r) => setTimeout(r, DELAY_MS + 100))
})

const run = UPSTREAM ? describe : describe.skip

run('a late Redis reply', () => {
  test('take: a message that left the list is still delivered', async () => {
    const pm = await import('./pending-messages')
    const pq = await import('./pending-queue')
    const msg = pm.buildPendingUserMessage({ renderedText: 'hi', source: 'agent.thread' })

    await pm.clearPendingUserMessages('u1', 's1')
    expect(await pm.enqueuePendingUserMessage('u1', 's1', msg)).toBe(true)
    lateCommand = 'LREM'
    const taking = pq.takePendingUserMessages('u1', 's1', [msg])
    const taken = await taking
    const left = await pq.listPendingUserMessages('u1', 's1')

    console.log('take:', { taken: taken.length, left: left.length })
    expect(taken.length + left.length).toBe(1)
  })

  test('enqueue: a stored message is not reported as refused', async () => {
    const pm = await import('./pending-messages')
    const pq = await import('./pending-queue')
    const msg = pm.buildPendingUserMessage({ renderedText: 'yo', source: 'agent.thread' })

    await pm.clearPendingUserMessages('u2', 's2')
    lateCommand = 'EVAL'
    const accepted = await pm.enqueuePendingUserMessage('u2', 's2', msg)

    await new Promise((r) => setTimeout(r, DELAY_MS + 200))
    const stored = (await pq.listPendingUserMessages('u2', 's2')).length

    console.log('enqueue:', { accepted, stored })
    expect(accepted).toBe(stored === 1)
  })

  test('enqueue: a refused copy under a waiting id never removes the waiting one', async () => {
    const pm = await import('./pending-messages')
    const pq = await import('./pending-queue')
    const first = {
      ...pm.buildPendingUserMessage({ renderedText: 'first', source: 'app' }),
      contentHash: 'first',
    }

    await pm.clearPendingUserMessages('u5', 's5')
    expect(await pm.enqueuePendingUserMessage('u5', 's5', first)).toBe(true)
    lateCommand = 'EVAL'
    const accepted = await pm.enqueuePendingUserMessage('u5', 's5', {
      ...first,
      renderedText: 'second',
      contentHash: 'second',
    })

    await new Promise((r) => setTimeout(r, DELAY_MS + 200))
    const left = await pq.listPendingUserMessages('u5', 's5')

    expect(accepted).toBe(false)
    expect(left.map((message) => message.renderedText)).toEqual(['first'])
  })

  test('requeue: a message is put back when the reply is late, not dropped', async () => {
    const pm = await import('./pending-messages')
    const pq = await import('./pending-queue')
    const msg = pm.buildPendingUserMessage({ renderedText: 'again', source: 'agent.thread' })

    await pm.clearPendingUserMessages('u6', 's6')
    lateCommand = 'EVAL'
    await pq.requeuePendingAtHead('u6', 's6', [msg])
    const left = await pq.listPendingUserMessages('u6', 's6')

    expect(left.map((message) => message.renderedText)).toEqual(['again'])
  })

  test('requeue: a write ioredis sends again after a lost reply stores the message once', async () => {
    const pm = await import('./pending-messages')
    const pq = await import('./pending-queue')
    const msg = pm.buildPendingUserMessage({ renderedText: 'once', source: 'agent.thread' })

    await pm.clearPendingUserMessages('u7', 's7')
    lostCommand = 'EVAL'
    await pq.requeuePendingAtHead('u7', 's7', [msg])
    const left = await pq.listPendingUserMessages('u7', 's7')

    expect(left.map((message) => message.renderedText)).toEqual(['once'])
  })

  test('requeue: a message removed before the write is sent again stays removed', async () => {
    const pm = await import('./pending-messages')
    const pq = await import('./pending-queue')
    const msg = pm.buildPendingUserMessage({ renderedText: 'gone', source: 'agent.thread' })
    const other = (await import('@/lib/redis')).getRedis().duplicate()
    let removed = 0

    await pm.clearPendingUserMessages('u8', 's8')
    lostCommand = 'EVAL'
    // As a Stop, a queue delete or a steer does: none of them waits for the turn putting it back.
    beforeClose = async () => {
      removed = await other.lrem(pm.pendingKey('u8', 's8'), 1, JSON.stringify(msg))
    }
    await pq.requeuePendingAtHead('u8', 's8', [msg])
    const left = await pq.listPendingUserMessages('u8', 's8')

    await other.quit()
    expect(removed).toBe(1)
    expect(left).toEqual([])
  })

  // 0 delays the first reply (the read, or main's one script), 2 the removal of the message.
  test.each([0, 2])(
    'drain: the messages it removed are returned (late reply #%d)',
    async (late) => {
      const pm = await import('./pending-messages')
      const pq = await import('./pending-queue')
      const msg = pm.buildPendingUserMessage({ renderedText: 'dr', source: 'agent.thread' })

      await pm.clearPendingUserMessages('u3', `s3-${late}`)
      await pm.enqueuePendingUserMessage('u3', `s3-${late}`, msg)
      lateCommand = late === 0 ? 'LRANGE' : 'LREM'
      const drained = await pm.drainPendingUserMessages('u3', `s3-${late}`)
      const left = await pq.listPendingUserMessages('u3', `s3-${late}`)

      console.log('drain:', { drained: drained.length, left: left.length })
      expect(drained.length + left.length).toBe(1)
    },
  )

  test('enqueue: a message a turn took while the push was late is reported queued', async () => {
    const pm = await import('./pending-messages')
    const msg = pm.buildPendingUserMessage({ renderedText: 'ra', source: 'agent.thread' })

    await pm.clearPendingUserMessages('u4', 's4')
    lateCommand = 'EVAL'
    const accepting = pm.enqueuePendingUserMessage('u4', 's4', msg)

    // Another connection's turn takes it from the list after the push ran, before the reply is back.
    const other = (await import('@/lib/redis')).getRedis().duplicate()

    let [raw] = await other.lrange(pm.pendingKey('u4', 's4'), 0, -1)

    for (let i = 0; i < 300 && !raw; i++) {
      await new Promise((r) => setTimeout(r, 10))
      ;[raw] = await other.lrange(pm.pendingKey('u4', 's4'), 0, -1)
    }

    const took = raw ? await other.lrem(pm.pendingKey('u4', 's4'), 1, raw) : 0

    await other.quit()
    const accepted = await accepting

    console.log('enqueue+drain:', { accepted, took })
    expect(took).toBe(1)
    expect(accepted).toBe(true)
  })
})
