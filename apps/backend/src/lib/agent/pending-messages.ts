// Messages sent while a session turn is running. Redis makes the queue visible
// to the replica owning the run; the local map serves single-process setups.
import { randomUUID } from 'node:crypto'

import type { MessageMetadata } from './message-metadata'
import type { Redis } from 'ioredis'

import { config } from '@/config'
import { cutUnsealed } from '@/lib/identity/encryption'
import { logEvent } from '@/lib/observability'
import { withRedis } from '@/lib/redis'

import { parkedFor, wakeUpKey } from './pending-message-types'

export { renderInjectedUserMessages } from './pending-message-render'

export { TRANSCRIPT_SOURCES, speaksInOf } from './pending-message-types'
export type { PendingUserMessage } from './pending-message-types'
import type { PendingUserMessage } from './pending-message-types'

// A queue has no size cap and no expiry: an accepted message waits until it runs,
// or until its sender is told why it will not.
const PENDING_TEXT_CHARS = 4_000

export function pendingKey(userId: string, sessionId: string): string {
  return `atlas:agentrun-pending:${userId}:${sessionId}`
}

// The sessions a queue was stored for, so finding queues never walks the keyspace.
export const QUEUED_SESSIONS_KEY = 'atlas:agentrun-pending-sessions'

// Never fall back here on Redis errors: another replica may own the run.
export const localQueues = new Map<string, PendingUserMessage[]>()

// withRedis already swallows operation failures, but a client that is missing
// or misbehaving throws before it gets that far. Losing the user's message —
// or failing the bridge handler carrying it — is the one outcome this module
// exists to prevent, so every Redis attempt degrades to null instead.
export async function tryRedis<T>(op: (client: Redis) => Promise<T>): Promise<T | null> {
  try {
    return await withRedis(op)
  } catch {
    return null
  }
}

/** A session's entry in QUEUED_SESSIONS_KEY, written with its queue. */
export function queuedSession(userId: string, sessionId: string): string {
  return `${userId}:${sessionId}`
}

export function buildPendingUserMessage(args: {
  renderedText: string
  source: string
  actorUserId?: string
  metadata?: MessageMetadata
}): PendingUserMessage {
  return {
    id: randomUUID(),
    renderedText: cutUnsealed(args.renderedText, PENDING_TEXT_CHARS),
    source: args.source,
    ...(args.metadata ? { metadata: args.metadata } : {}),
    ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
    receivedAt: new Date().toISOString(),
  }
}

const seenKey = (messageId: string) => `atlas:agentrun-pending-seen:${messageId}`

/** False when the message could not be parked anywhere — the caller must not
 *  report it as queued. */
export async function enqueuePendingUserMessage(
  userId: string,
  sessionId: string,
  message: PendingUserMessage,
): Promise<boolean> {
  const key = pendingKey(userId, sessionId)
  const wakeUp = wakeUpKey(message)

  // Read from config rather than lib/redis's helper: that helper is mocked
  // process-wide by another suite, and this decision must not depend on which
  // test file ran first.
  if (!config.redis.enabled) {
    const queue = localQueues.get(key) ?? []

    if (wakeUp && queue.some((parked) => wakeUpKey(parked) === wakeUp)) return true
    queue.push(message)
    localQueues.set(key, queue)

    return true
  }
  const stored = await tryRedis((c) =>
    c.eval(
      `
        redis.call('SADD', KEYS[2], ARGV[3])
        redis.call('SET', KEYS[3], 1, 'EX', 600)
        for _, raw in ipairs(ARGV[2] ~= '' and redis.call('LRANGE', KEYS[1], 0, -1) or {}) do
          local ok, item = pcall(cjson.decode, raw)
          if ok and type(item) == 'table' and (item.source == 'app' and 'app ' .. tostring(item.id)
            or item.source == 'agent.resource' and type(item.metadata) == 'table'
            and tostring(item.metadata.resourceUrl) .. ' ' .. tostring(item.renderedText)) == ARGV[2] then
            return 1
          end
        end
        redis.call('RPUSH', KEYS[1], ARGV[1])
        return 1
      `,
      3,
      key,
      QUEUED_SESSIONS_KEY,
      seenKey(message.id),
      JSON.stringify(message),
      wakeUp,
      queuedSession(userId, sessionId),
    ),
  )

  if (stored === 1) return true
  // No reply is not "not stored": the push may still land, and Redis runs the withdraw after
  // it. Gone but seen means a turn already took it, so it will run.
  const withdrawn = await removePendingUserMessage(userId, sessionId, message.id)

  if (!withdrawn && (await tryRedis((c) => c.exists(seenKey(message.id)))) === 1) return true
  logEvent('error', 'agent.pending_messages.enqueue_failed', {
    user_id: userId,
    session_id: sessionId,
    source: message.source,
  })

  return false
}

/** Remove one parked message by id. Used when the active execution principal
 * changes during the claim/enqueue handshake; the sender is then told to
 * retry instead of leaving an undeliverable instruction behind. */
export async function removePendingUserMessage(
  userId: string,
  sessionId: string,
  messageId: string,
): Promise<boolean> {
  const key = pendingKey(userId, sessionId)
  const local = localQueues.get(key) ?? []
  const localRemaining = local.filter((message) => message.id !== messageId)
  const removedLocal = localRemaining.length !== local.length

  if (localRemaining.length > 0) localQueues.set(key, localRemaining)
  else localQueues.delete(key)
  const removedRedis = await tryRedis((c) =>
    c.eval(
      `
        local items = redis.call('LRANGE', KEYS[1], 0, -1)
        redis.call('DEL', KEYS[1])
        local removed = 0
        for _, raw in ipairs(items) do
          local ok, item = pcall(cjson.decode, raw)
          if ok and item.id == ARGV[1] then
            removed = 1
          else
            redis.call('RPUSH', KEYS[1], raw)
          end
        end
        return removed
      `,
      1,
      key,
      messageId,
    ),
  )

  return removedLocal || removedRedis === 1
}

export function parsePending(raw: unknown): PendingUserMessage | null {
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as PendingUserMessage

    return typeof parsed?.renderedText === 'string' ? parsed : null
  } catch {
    return null
  }
}

/** Everything queued for a session, oldest first. */
export async function listPendingUserMessages(
  userId: string,
  sessionId: string,
): Promise<PendingUserMessage[]> {
  const key = pendingKey(userId, sessionId)
  const raw = await tryRedis((c) => c.lrange(key, 0, -1))
  const stored = (Array.isArray(raw) ? raw : []).map(parsePending).filter((m) => m !== null)

  return [...(localQueues.get(key) ?? []), ...stored]
}

/**
 * Remove exactly these messages. Each stored entry is removed by its own value,
 * so of two drains racing for one message only one gets it.
 */
export async function takePendingUserMessages(
  userId: string,
  sessionId: string,
  messages: readonly PendingUserMessage[],
): Promise<PendingUserMessage[]> {
  if (messages.length === 0) return []
  const key = pendingKey(userId, sessionId)
  const ids = new Set(messages.map((message) => message.id))
  const taken = new Set<string>()
  const local = localQueues.get(key) ?? []
  const remaining = local.filter((message) => !ids.has(message.id))

  for (const message of local) if (ids.has(message.id)) taken.add(message.id)
  if (remaining.length > 0) localQueues.set(key, remaining)
  else localQueues.delete(key)
  const raw = await tryRedis((c) => c.lrange(key, 0, -1))

  for (const value of Array.isArray(raw) ? raw : []) {
    const id = parsePending(value)?.id

    if (!id || !ids.has(id) || taken.has(id)) continue
    const removed = await tryRedis((c) => c.lrem(key, 1, value))

    // No reply is not "not removed": the command may still land. Redis runs a
    // connection's commands in order, so asking again tells; taken unless it is
    // confirmed still queued.
    if (removed === 1 || (removed === null && (await tryRedis((c) => c.lpos(key, value))) === null))
      taken.add(id)
  }

  return messages.filter((message) => taken.has(message.id))
}

/**
 * Takes what a turn carries and removes it from the queue. Without an actor that
 * is everything; with one, what that person sent, from the listed sources. Each
 * message is removed by its own value, so two drains racing (a step boundary and
 * the round boundary) cannot both deliver the same message.
 */
export async function drainPendingUserMessages(
  userId: string,
  sessionId: string,
  actorUserId?: string,
  sources?: readonly string[],
): Promise<PendingUserMessage[]> {
  const queue = await listPendingUserMessages(userId, sessionId)

  return takePendingUserMessages(
    userId,
    sessionId,
    actorUserId ? queue.filter(parkedFor(userId, actorUserId, sources)) : queue,
  )
}

export async function hasPendingUserMessages(
  userId: string,
  sessionId: string,
  actorUserId?: string,
  sources?: readonly string[],
): Promise<boolean> {
  const key = pendingKey(userId, sessionId)

  if (actorUserId) return await someParked(key, parkedFor(userId, actorUserId, sources))

  if ((localQueues.get(key)?.length ?? 0) > 0) return true
  const length = await tryRedis((c) => c.llen(key))

  return typeof length === 'number' && length > 0
}

/** Whether one acknowledged message is still waiting for a turn to consume it. */
export async function hasPendingUserMessage(
  userId: string,
  sessionId: string,
  messageId: string,
): Promise<boolean> {
  return await someParked(pendingKey(userId, sessionId), (message) => message.id === messageId)
}

async function someParked(key: string, matches: (message: PendingUserMessage) => boolean) {
  if ((localQueues.get(key) ?? []).some(matches)) return true
  const raw = await tryRedis((c) => c.lrange(key, 0, -1))

  return (Array.isArray(raw) ? raw : []).some((value) => {
    if (typeof value !== 'string') return false
    try {
      return matches(JSON.parse(value) as PendingUserMessage)
    } catch {
      return false
    }
  })
}

export async function clearPendingUserMessages(userId: string, sessionId: string): Promise<void> {
  const key = pendingKey(userId, sessionId)

  localQueues.delete(key)
  await tryRedis((c) => c.del(key))
}
