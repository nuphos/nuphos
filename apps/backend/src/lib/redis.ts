import { randomBytes } from 'node:crypto'

import Redis from 'ioredis'

import { config } from '@/config'
import { outsideTokenTeamScope } from '@/lib/identity/token-team-scope'
import { isShuttingDown } from '@/lib/lifecycle'
import { logEvent } from '@/lib/observability'
import { instrumentRedis } from '@/otel/instrumentation/redis'

import { trackRedisOp } from './redis-op-log'
import { parseRedisUrl } from './redis-url'
import { anyClientEnded, forceReconnect } from './redis-wedge'

import type { RedisOptions } from 'ioredis'

// Stable identity per backend pod. HOSTNAME is set by k8s to the pod name; on
// a dev machine it's typically unset, so we generate a random id per process
// rather than falling back to the machine hostname (which would collide across
// two local processes running on the same workstation).
export const replicaId: string =
  config.hostname ?? `atlas-${String(process.pid)}-${randomBytes(4).toString('hex')}`

const REDIS_OP_TIMEOUT_MESSAGE = 'redis op timeout'

// A socket that has received nothing this long after a command was written is
// dead (half-open), so ioredis destroys it and the retry strategy reconnects.
// A slow reply or a short event-loop stall still delivers bytes and keeps the
// connection; only the ops that outlive withRedis()'s timeout fail.
export const REDIS_SOCKET_TIMEOUT_MS = 5_000

let _client: Redis | null = null
let _subscriber: Redis | null = null

function buildOptions(): RedisOptions {
  return { ...redisTarget(), ...connectionOptions() }
}

/** One server from ATLAS_REDIS_URL when set, otherwise the Sentinels' master. */
function redisTarget(): RedisOptions {
  if (config.redis.url) return parseRedisUrl(config.redis.url)
  if (config.redis.sentinels.length === 0) {
    throw new Error('Set ATLAS_REDIS_URL, or list at least one host:port in ATLAS_REDIS_SENTINELS')
  }
  const sentinels = config.redis.sentinels.map((entry) => {
    const [host, portStr] = entry.split(':')

    if (!host) throw new Error(`Invalid ATLAS_REDIS_SENTINELS entry: ${entry}`)
    const port = portStr ? Number(portStr) : 26379

    if (!Number.isFinite(port)) throw new Error(`Invalid sentinel port in ${entry}`)

    return { host, port }
  })
  const natMap: Record<string, { host: string; port: number }> = {}

  for (const entry of config.redis.natMap) {
    const [from, to] = entry.split('=')

    if (!from || !to) throw new Error(`Invalid ATLAS_REDIS_NAT_MAP entry: ${entry}`)
    const [toHost, toPortStr] = to.split(':')

    if (!toHost || !toPortStr) throw new Error(`Invalid ATLAS_REDIS_NAT_MAP target: ${to}`)
    const toPort = Number(toPortStr)

    if (!Number.isFinite(toPort)) throw new Error(`Invalid ATLAS_REDIS_NAT_MAP port: ${to}`)
    natMap[from] = { host: toHost, port: toPort }
  }

  return {
    sentinels,
    name: config.redis.masterName,
    password: config.redis.password,
    sentinelPassword: config.redis.password,
    db: config.redis.db,
    ...(Object.keys(natMap).length > 0 ? { natMap } : {}),
  }
}

function connectionOptions(): RedisOptions {
  return {
    // Per-op fail-fast is enforced by the withRedis() timeout wrapper. The
    // offline queue covers the brief window between client construction and
    // first connection; maxRetriesPerRequest stops commands from looping
    // forever while Redis is unhealthy.
    maxRetriesPerRequest: 1,
    retryStrategy: (times: number) => Math.min(times * 200, 2_000),
    socketTimeout: REDIS_SOCKET_TIMEOUT_MS,
    // ioredis 6 defaults to RESP3 (a HELLO on every connect) and a 30s TCP
    // keep-alive delay. Keep the RESP2 handshake and the ioredis 5 delay of 0,
    // which enables keep-alive with the OS default idle time.
    protocol: 2,
    keepAlive: 0,
  }
}

export function redisEnabled(): boolean {
  return config.redis.enabled
}

// Failures repeat the same few messages, so the stack is left out: on a broken
// client it multiplied every one of thousands of lines per second.
function errorFields(err: unknown): { error_name: string; error_message: string } {
  return err instanceof Error
    ? { error_name: err.name, error_message: err.message }
    : { error_name: 'Error', error_message: String(err) }
}

function newClient(role: 'client' | 'subscriber'): Redis {
  // Made lazily, often inside a request: it must not keep that request's token limit.
  const client = outsideTokenTeamScope(() => new Redis(buildOptions()))

  client.on('error', (err) => {
    logEvent('warn', 'redis.client.error', { role, replica_id: replicaId, ...errorFields(err) })
  })
  client.on('end', () => {
    if (isShuttingDown()) return
    logEvent('error', 'redis.client.ended', { role, replica_id: replicaId })
  })
  instrumentRedis(client, { role })

  return client
}

export function getRedis(): Redis {
  _client ??= newClient('client')

  return _client
}

export function getSubscriber(): Redis {
  _subscriber ??= newClient('subscriber')

  return _subscriber
}

/** A subscriber can go silent without an error; only a new connection proves it again. */
export function reconnectSubscriber(): void {
  if (_subscriber && forceReconnect(_subscriber)) {
    logEvent('warn', 'redis.subscriber.forced_reconnect', { replica_id: replicaId })
  }
}

/** Liveness: a client in `end` never reconnects, so the pod must restart. */
export function redisClientEnded(): boolean {
  return anyClientEnded([_client, _subscriber])
}

/** Run a Redis op with a strict timeout. Returns null on disable / timeout / error
 *  so callers can fall back without try/catch noise. Logs at warn on failure.
 *
 *  Note: when the timeout wins the race, the underlying ioredis command keeps
 *  running until it completes or its own connection times out. We attach a
 *  no-op `.catch` so a late rejection from that abandoned promise doesn't
 *  surface as an unhandled rejection (which Bun treats as fatal). The server-
 *  side side-effect can still land later — callers that need stronger
 *  semantics (e.g. compare-and-delete) use Lua scripts.
 *
 *  `untilAnswered` drops the timeout, for a write where giving up loses data.
 *  A command already sent when the connection is lost is sent again after the
 *  reconnect, so the call then lasts as long as the outage: the op must be safe
 *  to run twice, and the caller must be able to wait that long. */
export async function withRedis<T>(
  op: (client: Redis) => Promise<T>,
  { untilAnswered = false } = {},
): Promise<T | null> {
  if (!redisEnabled()) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  let tracked: ReturnType<typeof trackRedisOp> | undefined

  try {
    const client = getRedis()

    tracked = trackRedisOp(client)
    const opPromise = op(client)

    tracked.sent()
    opPromise
      .then((reply) => {
        const slow = tracked?.slowReply(reply)

        if (slow) logEvent('warn', 'redis.operation.slow', { replica_id: replicaId, ...slow })
      })
      .catch(() => {})
    const timeout = new Promise<T>((_, reject) => {
      if (untilAnswered) return
      timer = setTimeout(() => {
        reject(new Error(REDIS_OP_TIMEOUT_MESSAGE))
      }, config.redis.opTimeoutMs)
    })
    const result = await Promise.race<T>([opPromise, timeout])

    return result
  } catch (err) {
    logEvent('warn', 'redis.operation.failed', {
      replica_id: replicaId,
      ...tracked?.fields(),
      ...errorFields(err),
    })

    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * One run of a periodic job across every replica: true for the first replica to
 * claim `key`, false for the others until the claim expires after `ttlMs`.
 * Without Redis there is one process, so it always runs; a Redis error skips the
 * run rather than letting every replica do it.
 */
export async function claimRun(key: string, ttlMs: number): Promise<boolean> {
  if (!redisEnabled()) return true

  return (await withRedis((c) => c.set(key, replicaId, 'PX', ttlMs, 'NX'))) === 'OK'
}

export async function pingRedis(): Promise<boolean> {
  const result = await withRedis((c) => c.ping())

  return result === 'PONG'
}

export async function closeRedis(): Promise<void> {
  const tasks: Promise<unknown>[] = []

  if (_client) tasks.push(_client.quit().catch(() => {}))
  if (_subscriber) tasks.push(_subscriber.quit().catch(() => {}))
  await Promise.allSettled(tasks)
  _client = null
  _subscriber = null
}
