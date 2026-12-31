// A send under the id of one still waiting: a copy takes no second slot, a different
// message is refused and the first one stays. The Redis half needs TEST_REDIS_URL (CI sets it).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import {
  buildPendingUserMessage,
  clearPendingUserMessages,
  enqueuePendingUserMessage,
  listPendingUserMessages,
} from './pending-messages'
import { sentContentHash } from './sent-content-hash'
import { requeueTurnQueue } from './session-released'

import type { PendingUserMessage } from './pending-message-types'

const REDIS_URL = process.env.TEST_REDIS_URL ?? ''
const USER = 'same-id-user'
const SESSION = 'same-id-session'

const send = (text: string, id = 'm1'): PendingUserMessage => ({
  ...buildPendingUserMessage({ renderedText: text, source: 'app', actorUserId: USER }),
  id,
  contentHash: sentContentHash(USER, [{ type: 'text', text }]),
})

const enqueue = (message: PendingUserMessage) => enqueuePendingUserMessage(USER, SESSION, message)
const waiting = async () =>
  (await listPendingUserMessages(USER, SESSION)).map((message) => message.renderedText)

function cases() {
  beforeEach(async () => {
    await clearPendingUserMessages(USER, SESSION)
  })

  test('a copy of a waiting message is accepted and takes no second slot', async () => {
    expect(await enqueue(send('hello'))).toBe(true)
    expect(await enqueue(send('hello'))).toBe(true)
    expect(await waiting()).toEqual(['hello'])
  })

  test('a different message under its id is refused, and the first one stays', async () => {
    expect(await enqueue(send('first'))).toBe(true)
    expect(await enqueue(send('second'))).toBe('conflict')
    expect(await waiting()).toEqual(['first'])
  })

  test('of different messages sent at once under one id, exactly one is accepted', async () => {
    const results = await Promise.all(['a', 'b', 'c', 'd'].map((text) => enqueue(send(text))))

    expect(results.filter((result) => result === true)).toHaveLength(1)
    expect(results.filter((result) => result === 'conflict')).toHaveLength(3)
    expect(await waiting()).toHaveLength(1)
  })

  test('an entry queued without a hash refuses nothing', async () => {
    const { contentHash: _, ...old } = send('queued by an older server')

    expect(await enqueue(old)).toBe(true)
    expect(await enqueue(send('something else'))).toBe(true)
    expect(await waiting()).toEqual(['queued by an older server'])
  })

  test('putting back a different message under a waiting id keeps the waiting one', async () => {
    await enqueue(send('waiting'))
    await requeueTurnQueue(USER, SESSION, [send('released')])
    expect(await waiting()).toEqual(['waiting'])
  })

  test('putting back a resource event that waits again adds no second copy', async () => {
    const event = (): PendingUserMessage => ({
      ...buildPendingUserMessage({ renderedText: 'checks failed', source: 'agent.resource' }),
      metadata: { resourceUrl: 'https://example.com/pr/1' } as never,
    })

    await enqueue(event())
    await requeueTurnQueue(USER, SESSION, [event(), send('other', 'm2')])
    expect(await waiting()).toEqual(['other', 'checks failed'])
  })
}

describe('same id in one process', cases)

describe.skipIf(!REDIS_URL)('same id in Redis', () => {
  let saved = { url: undefined as string | undefined, enabled: false }

  beforeAll(async () => {
    const { config } = await import('@/config')
    const { closeRedis } = await import('@/lib/redis')

    saved = { url: config.redis.url, enabled: config.redis.enabled }
    await closeRedis()
    Object.assign(config.redis, { url: REDIS_URL, enabled: true })
  })
  afterAll(async () => {
    const { config } = await import('@/config')
    const { closeRedis } = await import('@/lib/redis')

    await clearPendingUserMessages(USER, SESSION)
    await closeRedis()
    Object.assign(config.redis, saved)
  })

  cases()
})
