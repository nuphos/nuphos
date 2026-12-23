// A Redis reply that arrives after `opTimeoutMs` must not change what the queue
// holds. Needs a real Redis (ATLAS_REDIS_URL via the proxy below); skipped without one.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import net from 'node:net'

const UPSTREAM = process.env.LATE_REPLY_REDIS ?? ''
const DELAY_MS = 800
let delayNext = false
let skip = 0
let proxy: net.Server | undefined

beforeAll(async () => {
  if (!UPSTREAM) return
  const [host, port] = UPSTREAM.split(':')

  proxy = net.createServer((client) => {
    const up = net.connect(Number(port), host)

    client.on('data', (d) => up.write(d))
    let due = 0

    // Replies stay in order: once one is late, everything after it waits behind it.
    up.on('data', (d) => {
      if (delayNext && skip-- <= 0) {
        delayNext = false
        due = Date.now() + DELAY_MS
      }
      setTimeout(() => client.write(d), Math.max(0, due - Date.now()))
    })
    client.on('error', () => up.destroy())
    up.on('error', () => client.destroy())
    client.on('close', () => up.destroy())
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  process.env.ATLAS_REDIS_URL = `redis://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`
})
afterAll(() => proxy?.close())

const run = UPSTREAM ? describe : describe.skip

run('a late Redis reply', () => {
  test('take: a message that left the list is still delivered', async () => {
    const pm = await import('./pending-messages')
    const pq = await import('./pending-queue')
    const msg = pm.buildPendingUserMessage({ renderedText: 'hi', source: 'agent.thread' })

    await pm.clearPendingUserMessages('u1', 's1')
    expect(await pm.enqueuePendingUserMessage('u1', 's1', msg)).toBe(true)
    // Let LRANGE answer, delay the LREM reply.
    skip = 1
    delayNext = true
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
    skip = 0
    delayNext = true
    const accepted = await pm.enqueuePendingUserMessage('u2', 's2', msg)

    await new Promise((r) => setTimeout(r, DELAY_MS + 200))
    const stored = (await pq.listPendingUserMessages('u2', 's2')).length

    console.log('enqueue:', { accepted, stored })
    expect(accepted).toBe(stored === 1)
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
      skip = late
      delayNext = true
      const drained = await pm.drainPendingUserMessages('u3', `s3-${late}`)
      const left = await pq.listPendingUserMessages('u3', `s3-${late}`)

      console.log('drain:', { drained: drained.length, left: left.length })
      expect(drained.length + left.length).toBe(1)
    },
  )
})
