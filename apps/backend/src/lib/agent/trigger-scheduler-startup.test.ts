// Backend startup against a real queue: `initTriggerScheduler` runs before the server listens.
// Runs when TEST_REDIS_URL is set.
import net from 'node:net'

import { Queue } from 'bullmq'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import Redis from 'ioredis'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { useDb } from '@/lib/test/doubles/db'

import { initTriggerScheduler, shutdownTriggerScheduler } from './trigger-scheduler'
import { AGENT_TRIGGER_QUEUE, buildBullMQConnection } from './trigger-scheduler-setup'

import type * as dbActual from '@/lib/db'

const url = process.env.TEST_REDIS_URL
const REPLY_DELAY_MS = 20
const TRIGGERS = 200
const saved = { ...config.redis }
let triggers: { _id: ObjectId; cronExpression: string }[] = []
/** What the next reads of the enabled cron Triggers return, before `triggers` again. */
let nextReads: (typeof triggers)[] = []
/** The Triggers whose fires reached the worker. */
const fired = new Set<string>()
let proxy: net.Server
let queue: Queue

useDb({
  db: (() => ({
    collection: () => ({
      find: () => ({ toArray: async () => nextReads.shift() ?? triggers }),
      countDocuments: async (filter: { _id: ObjectId }) =>
        triggers.filter(({ _id }) => _id.equals(filter._id)).length,
      findOne: async ({ _id }: { _id: ObjectId }) => {
        fired.add(_id.toString())

        return null
      },
    }),
  })) as unknown as typeof dbActual.db,
})

/** Redis with every reply late, as over a slow network. Commands sent together share the wait. */
async function slowRedis(target: URL): Promise<number> {
  proxy = net.createServer((client) => {
    const upstream = net.connect(Number(target.port || 6379), target.hostname)

    client.on('data', (chunk) => upstream.write(chunk))
    upstream.on('data', (chunk) => {
      setTimeout(() => {
        if (client.writable) client.write(chunk)
      }, REPLY_DELAY_MS)
    })
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))

  return (proxy.address() as net.AddressInfo).port
}

const makeTriggers = (count: number) =>
  Array.from({ length: count }, () => ({ _id: new ObjectId(), cronExpression: '0 0 1 1 *' }))

const cronSchedules = async () =>
  (await queue.getJobSchedulers()).filter(({ key }) => key.startsWith('trigger:'))

beforeAll(async () => {
  if (!url) return
  const target = new URL(url)

  config.redis.enabled = true
  config.redis.url = url
  queue = new Queue(AGENT_TRIGGER_QUEUE, { connection: buildBullMQConnection() })
  target.port = String(await slowRedis(new URL(url)))
  target.hostname = '127.0.0.1'
  config.redis.url = target.toString()
})

beforeEach(async () => {
  if (!url) return
  await queue.obliterate({ force: true })
  fired.clear()
  nextReads = []
})

afterAll(async () => {
  Object.assign(config.redis, saved)
  if (!url) return
  await queue.obliterate({ force: true })
  await queue.close()
  proxy.close()
})

test.skipIf(!url)('startup does not wait for Redis once per Trigger', async () => {
  triggers = makeTriggers(TRIGGERS)

  // The first start registers every schedule; the second finds them all in place.
  for (const _ of ['first', 'second']) {
    const startedAt = performance.now()

    await initTriggerScheduler()
    const elapsed = performance.now() - startedAt

    await shutdownTriggerScheduler()
    // One reply per Trigger alone would take TRIGGERS * REPLY_DELAY_MS.
    expect(elapsed).toBeLessThan((TRIGGERS * REPLY_DELAY_MS) / 2)
    expect(await cronSchedules()).toHaveLength(TRIGGERS)
    expect(await queue.getDelayedCount()).toBeGreaterThanOrEqual(TRIGGERS)
  }
})

test.skipIf(!url)(
  'a fire that came due while the backend was down still runs',
  async () => {
    triggers = makeTriggers(30)
    await initTriggerScheduler()
    await shutdownTriggerScheduler()
    const ids = triggers.map(({ _id }) => _id.toString())

    for (const { key, next } of await cronSchedules())
      await (await queue.getJob(`repeat:${key}:${String(next)}`))?.promote()

    await initTriggerScheduler()
    for (let i = 0; i < 100 && fired.size < ids.length; i += 1) await Bun.sleep(50)
    await shutdownTriggerScheduler()

    expect(fired).toEqual(new Set(ids))
    // Each has its following fire queued, once.
    expect(await cronSchedules()).toHaveLength(ids.length)
    const queued = (await queue.getDelayed()).filter(({ name }) => name === 'run-trigger')

    expect(queued).toHaveLength(ids.length)
    expect(new Set(queued.map(({ data }) => data.triggerId))).toEqual(new Set(ids))
  },
  20_000,
)

test.skipIf(!url)('startup applies edits, removes orphans and restores a lost fire', async () => {
  triggers = makeTriggers(4)
  await initTriggerScheduler()
  await shutdownTriggerScheduler()
  const [kept, edited, removed, lost] = triggers.map(({ _id }) => `trigger:${_id.toString()}`)
  const before = new Map((await cronSchedules()).map(({ key, next }) => [key, next]))

  triggers[1]!.cronExpression = '0 0 2 2 *'
  triggers.splice(2, 1)
  // BullMQ refuses to remove a schedule's queued fire, so take it out of Redis directly.
  const fire = `repeat:${lost!}:${String(before.get(lost!))}`
  const redis = new Redis(url!)

  await redis.zrem(queue.toKey('delayed'), fire)
  await redis.del(queue.toKey(fire))
  redis.disconnect()
  await initTriggerScheduler()
  await shutdownTriggerScheduler()

  const after = new Map((await cronSchedules()).map((scheduler) => [scheduler.key, scheduler]))

  expect(new Set(after.keys())).toEqual(new Set([kept!, edited!, lost!]))
  expect(after.get(edited!)?.pattern).toEndWith('0 0 2 2 *')
  expect(after.get(edited!)?.next).not.toBe(before.get(edited!))
  expect(after.get(kept!)?.next).toBe(before.get(kept!))
  expect(after.has(removed!)).toBe(false)
  for (const { key, next } of after.values())
    expect(await queue.getJobState(`repeat:${key}:${String(next)}`)).toBe('delayed')
})

test.skipIf(!url)('a Trigger enabled while startup runs keeps its schedule', async () => {
  triggers = makeTriggers(3)
  await initTriggerScheduler()
  await shutdownTriggerScheduler()
  const [kept, enabled, disabled] = triggers

  // Another replica enables one and disables one after startup first reads the Triggers.
  nextReads = [[kept!, disabled!]]
  triggers = [kept!, enabled!]
  await initTriggerScheduler()
  await shutdownTriggerScheduler()

  expect(new Set((await cronSchedules()).map(({ key }) => key))).toEqual(
    new Set(triggers.map(({ _id }) => `trigger:${_id.toString()}`)),
  )
})
