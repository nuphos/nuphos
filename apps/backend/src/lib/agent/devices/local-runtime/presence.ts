import { redisEnabled, withRedis } from '@/lib/redis'

import { parseJson } from './protocol'
import { processSingleton } from './singleton'
import { statusAgents } from './status-agents'

import type { BoxMetrics } from '../metrics-schema'
import type { LocalRuntimeStatus } from './protocol'

export const RUNTIME_PRESENCE_TTL_SEC = 15
export const RUNTIME_PRESENCE_HEARTBEAT_MS = 5_000

/**
 * Exists exactly while a tunnel socket is open: written on open, deleted on
 * close, and kept alive only by the desktop answering the socket's pings.
 */
export type LocalRuntimePresence = {
  /** The tunnel connection currently holding the device; streams are addressed to it. */
  conn: string
  /** The app holding the tunnel, as it named itself in `x-atlas-client`
   *  (`nuphos-desktop/0.94.0`). Absent from a host that sends no such header. */
  client?: string
  status?: LocalRuntimeStatus
  seenAt: number
  metrics?: BoxMetrics
  metricsReceivedAt?: number
  /** When data last moved on one of its streams other than `control`, or its tunnel opened. */
  usedAt?: number
}

/**
 * Whether a status is published at once rather than on the next heartbeat: a failed model
 * catalog became usable, or an agent update started or ended, which its card reads back.
 */
export function publishAtOnce(
  previousStatus: LocalRuntimeStatus | undefined,
  reported: LocalRuntimeStatus,
): boolean {
  return (
    statusAgents(reported).some((agent) => {
      if (!agent.models?.models.length || agent.models.failed) return false
      const previous = agent.instanceId
        ? previousStatus?.instances?.find((entry) => entry.instanceId === agent.instanceId)
        : previousStatus?.agents[agent.provider]

      return Boolean(previous?.models?.failed)
    }) || JSON.stringify(previousStatus?.agentUpdate) !== JSON.stringify(reported.agentUpdate)
  )
}

let failedReads = 0

/** How many presence reads failed: unchanged across a check means none of its reads did. */
export function failedPresenceReads(): number {
  return failedReads
}

export type LocalRuntimePresenceStore = {
  /** Null when the store cannot be read either, unless `orThrow`: that says nothing about the computer. */
  get(
    userId: string,
    deviceId: string,
    options?: { orThrow: boolean },
  ): Promise<LocalRuntimePresence | null>
  /** Takes the computer for `conn`, as `presence` when given, and names the tunnel it replaced. */
  claim(
    userId: string,
    deviceId: string,
    conn: string,
    presence?: LocalRuntimePresence,
  ): Promise<string | null>
  put(userId: string, deviceId: string, presence: LocalRuntimePresence): Promise<boolean>
  /** Clears only while `conn` still holds the device, so a newer tunnel is never erased. */
  clear(userId: string, deviceId: string, conn: string): Promise<void>
}

function presenceKey(userId: string, deviceId: string): string {
  return `agent:device:runtime:presence:${userId}:${deviceId}`
}

const CLEAR_IF_CONN = `
local raw = redis.call('GET', KEYS[1])
if raw and cjson.decode(raw).conn == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`

export function createRedisPresenceStore(): LocalRuntimePresenceStore {
  // Reads issued in the same tick share one MGET, so a list of N computers costs one
  // round trip and one timeout rather than N. Each key is asked for once: a page of
  // conversations on one computer would otherwise fetch its record once per row.
  let batch: { keys: string[]; values: Promise<(string | null)[] | null> } | null = null

  /** Undefined when the read failed, null when nothing is stored. */
  function read(key: string): Promise<string | null | undefined> {
    if (!batch) {
      const keys: string[] = []

      batch = {
        keys,
        values: Promise.resolve().then(() => {
          batch = null

          return withRedis((c) => c.mget(keys))
        }),
      }
    }
    const at = batch.keys.indexOf(key)
    const index = at < 0 ? batch.keys.push(key) - 1 : at

    return batch.values.then((values) => (values ? (values[index] ?? null) : undefined))
  }

  return {
    async get(userId, deviceId, options) {
      const raw = await read(presenceKey(userId, deviceId))

      if (raw === undefined) failedReads++
      if (raw === undefined && options?.orThrow) throw new Error('Device presence unavailable')

      const presence = raw ? parseJson<LocalRuntimePresence>(raw) : null

      return presence?.seenAt ? presence : null
    },
    async claim(userId, deviceId, conn, presence) {
      const previous = await withRedis((c) =>
        c.eval(
          `local old = redis.call('GET', KEYS[1])
         redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
         return old or ''`,
          1,
          presenceKey(userId, deviceId),
          JSON.stringify({ ...presence, conn, seenAt: presence?.seenAt ?? 0 }),
          RUNTIME_PRESENCE_TTL_SEC,
        ),
      )

      if (previous == null) throw new Error('Device presence unavailable')

      return typeof previous === 'string'
        ? (parseJson<LocalRuntimePresence>(previous)?.conn ?? null)
        : null
    },
    async put(userId, deviceId, presence) {
      const updated = await withRedis((c) =>
        c.eval(
          `local raw = redis.call('GET', KEYS[1])
         if raw and cjson.decode(raw).conn ~= ARGV[1] then return 0 end
         redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
         return 1`,
          1,
          presenceKey(userId, deviceId),
          presence.conn,
          JSON.stringify(presence),
          RUNTIME_PRESENCE_TTL_SEC,
        ),
      )

      // Only Redis saying another conn holds it ends the tunnel; a timed-out write proves nothing.
      return updated !== 0
    },
    async clear(userId, deviceId, conn) {
      await withRedis((c) => c.eval(CLEAR_IF_CONN, 1, presenceKey(userId, deviceId), conn))
    },
  }
}

export function createMemoryPresenceStore(now = () => Date.now()): LocalRuntimePresenceStore {
  const entries = new Map<string, { presence: LocalRuntimePresence; expiresAt: number }>()

  return {
    get(userId, deviceId) {
      const key = presenceKey(userId, deviceId)
      const entry = entries.get(key)

      if (entry && entry.expiresAt <= now()) entries.delete(key)

      return Promise.resolve(
        entry && entry.expiresAt > now() && entry.presence.seenAt ? entry.presence : null,
      )
    },
    claim(userId, deviceId, conn, presence) {
      const key = presenceKey(userId, deviceId)
      const old = entries.get(key)

      entries.set(key, {
        presence: { ...presence, conn, seenAt: presence?.seenAt ?? 0 },
        expiresAt: now() + RUNTIME_PRESENCE_TTL_SEC * 1000,
      })

      return Promise.resolve(old && old.expiresAt > now() ? old.presence.conn : null)
    },
    put(userId, deviceId, presence) {
      const old = entries.get(presenceKey(userId, deviceId))

      if (old && old.expiresAt > now() && old.presence.conn !== presence.conn)
        return Promise.resolve(false)
      entries.set(presenceKey(userId, deviceId), {
        presence,
        expiresAt: now() + RUNTIME_PRESENCE_TTL_SEC * 1000,
      })

      return Promise.resolve(true)
    },
    clear(userId, deviceId, conn) {
      const key = presenceKey(userId, deviceId)

      if (entries.get(key)?.presence.conn === conn) entries.delete(key)

      return Promise.resolve()
    },
  }
}

export function runtimePresenceStore(): LocalRuntimePresenceStore {
  return processSingleton('presence', () =>
    redisEnabled() ? createRedisPresenceStore() : createMemoryPresenceStore(),
  )
}
