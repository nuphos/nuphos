import { randomUUID } from 'node:crypto'

import { expect, test } from 'bun:test'
import { DelayedError } from 'bullmq'
import Redis from 'ioredis'

import { useRedis } from '@/lib/test/doubles/redis'

import { collectResourceEvents, runResourceJob } from './resource-window'

import type { ResourceTurn } from './resource-webhook'

const url = process.env.TEST_REDIS_URL
const sessionId = randomUUID()
const other = randomUUID()
const data = (messageId: string, session = sessionId) => ({
  sessionId: session,
  resourceId: 'pull',
  messageId,
  summary: 'review submitted',
})
const key = (session: string) => 'atlas:resource-wake:{' + session + '}:'
let client: Redis

useRedis({
  withRedis: async (op) => op(client),
})

test.skipIf(!url)(
  'Redis groups separate deliveries once, retains failures and isolates windows',
  async () => {
    client = new Redis(url!)
    const delays: number[] = []
    const attempts: ResourceTurn[][] = []
    const first = data('first')
    const job = {
      data: first,
      moveToDelayed: async (at: number) => {
        delays.push(at)
      },
    }
    const deliver = async (events: ResourceTurn[]) => {
      attempts.push(events)
    }
    const before = Date.now()

    try {
      await expect(runResourceJob(job, 'token', deliver)).rejects.toBeInstanceOf(DelayedError)
      expect(delays[0]).toBeGreaterThanOrEqual(before + 19000)
      const window = key(sessionId) + 'open'

      // A replay and a new event with identical text only add the latter.
      await client.pexpire(window, 5000)
      await Promise.all(
        ['next', 'next', 'more'].map((messageId) =>
          runResourceJob({ ...job, data: data(messageId) }, 'token', deliver),
        ),
      )
      expect(await client.pttl(window)).toBeLessThanOrEqual(5000)
      expect(await collectResourceEvents(client, data('other', other))).toBeGreaterThan(0)
      expect(attempts).toHaveLength(0)
      // Expire the clock in Redis rather than sleeping for 20 seconds.
      await client.del(window)
      expect(await collectResourceEvents(client, data('later'))).toBeGreaterThan(0)
      await expect(
        runResourceJob(job, 'token', async (events) => {
          attempts.push(events)
          throw new Error('busy')
        }),
      ).rejects.toThrow('busy')
      await runResourceJob(job, 'token', deliver)
      await runResourceJob(job, 'token', deliver)
      const batch = [first, data('next'), data('more')]

      expect(attempts).toEqual([batch, batch])
      await client.del(window)
      expect(await collectResourceEvents(client, data('later'))).toEqual([data('later')])
      await client.del(key(other) + 'open')
      expect(await collectResourceEvents(client, data('other', other))).toEqual([
        data('other', other),
      ])
    } finally {
      for (const session of [sessionId, other]) {
        const keys = [
          'open',
          ...['first', 'next', 'more', 'later', 'other'].flatMap((id) => [
            'event:' + id,
            'batch:' + id,
          ]),
        ]

        await client.del(...keys.map((name) => key(session) + name))
      }
      client.disconnect()
    }
  },
)
