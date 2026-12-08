import { afterAll, afterEach, expect, spyOn, test } from 'bun:test'
import { Queue } from 'bullmq'

import { config } from '@/config'
import { useRedis } from '@/lib/test/doubles/redis'

import { closeThreadQueue, enqueueAnswerDelivery } from './thread-queue'

useRedis({ redisEnabled: () => true })
const sentinels = config.redis.sentinels

config.redis.sentinels = ['127.0.0.1:26379']

const added: { jobId?: string; delay?: number }[] = []
const add = spyOn(Queue.prototype, 'add').mockImplementation((async (
  _name: string,
  _data: unknown,
  opts: { jobId?: string; delay?: number },
) => {
  added.push(opts)
}) as never)

afterAll(() => {
  add.mockRestore()
  config.redis.sentinels = sentinels
})
afterEach(async () => {
  added.length = 0
  await closeThreadQueue()
})

test('each claim of a waiting answer gets its own lease job', async () => {
  const first = new Date('2026-12-06T08:00:00Z').toISOString()
  const second = new Date('2026-12-06T08:05:00Z').toISOString()

  await enqueueAnswerDelivery('session', 'request', first, 'lease')
  await enqueueAnswerDelivery('session', 'request', second, 'lease')

  // The same id would be dropped by BullMQ as a duplicate while the first job is still active or delayed.
  expect(added).toHaveLength(2)
  expect(added[0]?.jobId).not.toBe(added[1]?.jobId)
})
