import { DelayedError } from 'bullmq'

import { withRedis } from '@/lib/redis'

import type { ResourceTurn } from './resource-webhook'
import type { Job } from 'bullmq'
import type { Redis } from 'ioredis'

// Long enough for CI notifications 17 seconds apart. New deliveries never extend it.
const WINDOW_MS = 20_000
// Match the completed-job retention in thread-queue. A retry must find the same batch.
const RETENTION_SECONDS = 30 * 86400

// The first already durable BullMQ job owns the window. Persist every event before
// acknowledging a follower, including different deliveries with the same description.
// On retry the owner reads the same immutable list, even if a new window is open.
const COLLECT = `
  local owner = redis.call('GET', KEYS[2])
  local open = redis.call('GET', KEYS[1])
  if not owner then
    if not open then
      open = ARGV[1]
      redis.call('SET', KEYS[1], open, 'PX', ARGV[3])
    end
    owner = open
    local list = ARGV[5] .. owner
    redis.call('RPUSH', list, ARGV[2])
    redis.call('EXPIRE', list, ARGV[4])
    redis.call('SET', KEYS[2], owner, 'EX', ARGV[4])
  end
  if owner ~= ARGV[1] then return {} end
  if owner == open then return {redis.call('PTTL', KEYS[1])} end
  return redis.call('LRANGE', ARGV[5] .. owner, 0, -1)
`

const prefix = (id: string) => `atlas:resource-wake:{${id}}:`

export async function collectResourceEvents(
  redis: Pick<Redis, 'eval'>,
  data: ResourceTurn,
  windowMs = WINDOW_MS,
): Promise<number | ResourceTurn[]> {
  const key = prefix(data.sessionId)
  const result = (await redis.eval(
    COLLECT,
    2,
    key + 'open',
    key + 'event:' + data.messageId,
    data.messageId,
    JSON.stringify(data),
    windowMs,
    RETENTION_SECONDS,
    key + 'batch:',
  )) as (number | string)[]

  if (typeof result[0] === 'number') return Math.max(1, result[0])

  return result.map((raw) => JSON.parse(String(raw)) as ResourceTurn)
}

export async function runResourceJob(
  job: Pick<Job<ResourceTurn>, 'data' | 'moveToDelayed'>,
  token: string | undefined,
  deliver: (events: ResourceTurn[]) => Promise<void>,
) {
  const events = await withRedis((redis) => collectResourceEvents(redis, job.data))

  if (events === null) throw new Error('Could not collect linked resource events')
  if (typeof events === 'number') {
    // Do not occupy one of the scheduler's three workers while more events arrive.
    await job.moveToDelayed(Date.now() + events, token)
    throw new DelayedError()
  }
  if (!events.length) return
  await deliver(events)
  // Only after successful delivery. On failure the next attempt rereads the full list.
  await withRedis((redis) => redis.del(prefix(job.data.sessionId) + 'batch:' + job.data.messageId))
}
