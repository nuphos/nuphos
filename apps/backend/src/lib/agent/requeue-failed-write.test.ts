// A turn that could not run puts its messages back on the session queue. When that
// Redis write fails, nobody may be told they wait there.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'
import { useRedis } from '@/lib/test/doubles/redis'
import { requeueUnsent } from '@/routes/agent/chat-preview-run'

import { buildPendingUserMessage } from './pending-messages'
import { requeueTurnQueue } from './session-released'

const message = () => buildPendingUserMessage({ renderedText: 'hi', source: 'app' })
const turn = { userId: 'owner', teamId: 'team', sessionId: 'lost-write', endpoint: {} as never }
const { enabled } = config.redis
// What the write itself answers, and what a look at the list answers after it.
let found: number | null = null

useRedis({
  redisEnabled: () => true,
  withRedis: (async (op: (client: unknown) => Promise<unknown>) =>
    op({ eval: async () => null, lpos: async () => found }).catch(() => null)) as never,
})

beforeEach(() => {
  config.redis.enabled = true
  found = null
})
afterEach(() => {
  config.redis.enabled = enabled
})

describe('a failed write while putting messages back', () => {
  test('a refused head is not reported as put back', async () => {
    await expect(requeueTurnQueue('owner', 'lost-write', [], message())).rejects.toThrow(
      'could not be kept',
    )
  })

  test('messages behind no head are not reported as put back', async () => {
    await expect(requeueTurnQueue('owner', 'lost-write', [message()])).rejects.toThrow(
      'could not be kept',
    )
  })

  test('a late reply whose write landed is put back', async () => {
    found = 0
    await requeueTurnQueue('owner', 'lost-write', [], message())
  })

  test('a direct send is told its refusal, not that it waits', async () => {
    const queued = message()

    expect(await requeueUnsent({ ...turn, queued, direct: true }, [], [])).toBe(false)
  })

  test('a send that never left the queue still waits there', async () => {
    const queued = message()

    expect(await requeueUnsent({ ...turn, queued }, [message()], [])).toBe(true)
  })
})
