// A session's one message queue, read in arrival order. Human sends and agent
// messages wait in the same list; the turn that starts next takes its head.

import { config } from '@/config'
import { logEvent } from '@/lib/observability'
import { withRedis } from '@/lib/redis'

import { differentSend, TRANSCRIPT_SOURCES, wakeUpKey } from './pending-message-types'
import {
  listPendingUserMessages,
  parsePending,
  localQueues,
  pendingKey,
  QUEUED_SESSIONS_KEY,
  queuedSession,
  takePendingUserMessages,
} from './pending-messages'
import { REQUEUE_SCRIPT } from './pending-requeue-script'
import { runsAlone } from './teammate-answerer'

import type { PendingUserMessage } from './pending-message-types'
import type { Redis } from 'ioredis'

export { listPendingUserMessages, takePendingUserMessages }

async function tryRedis<T>(op: (client: Redis) => Promise<T>): Promise<T | null> {
  try {
    return await withRedis(op)
  } catch {
    return null
  }
}

/**
 * The questions queued messages answer or dismiss, each with the message: a
 * reply typed in the chat, or the notice of a card's answer.
 */
export async function queuedAnswers(
  userId: string,
  sessionId: string,
): Promise<Map<string, PendingUserMessage>> {
  const answers = new Map<string, PendingUserMessage>()

  for (const message of await listPendingUserMessages(userId, sessionId)) {
    const id = message.answers?.id ?? message.chat?.decisionReplyTo

    if (id && !answers.has(id)) answers.set(id, message)
  }

  return answers
}

const isTranscriptMessage = (message: PendingUserMessage) =>
  (TRANSCRIPT_SOURCES as readonly string[]).includes(message.source)

// An agent or a resource event speaks for no person: it never joins a person's turn.
const AGENT_SOURCES: ReadonlySet<string> = new Set(['agent.thread', 'agent.resource'])

/**
 * The messages the next turn answers: every waiting transcript message up to the
 * first app send or teammate's answer to a question, whoever sent it, so a backlog
 * is answered in one turn. Each of those runs alone, as its sender's own turn. A
 * channel message stays where it is, and so does an older client's steering
 * message from a teammate: only that teammate's own turn may answer it.
 */
export function queueHead(
  queue: readonly PendingUserMessage[],
  ownerUserId: string,
): PendingUserMessage[] {
  const alone = (message: PendingUserMessage) => runsAlone(message, ownerUserId)
  const waiting = queue.filter(
    (message) =>
      isTranscriptMessage(message) &&
      (alone(message) || (message.actorUserId ?? ownerUserId) === ownerUserId),
  )
  const first = waiting.findIndex(alone)

  if (first === 0) return waiting.slice(0, 1)

  return first === -1 ? waiting : waiting.slice(0, first)
}

/** Whether a turn waits to start; a new message must queue behind it, not overtake it. */
export async function hasQueuedTranscriptMessage(userId: string, sessionId: string) {
  return queueHead(await listPendingUserMessages(userId, sessionId), userId).length > 0
}

/** Whether this person sent a message that waits: only that supersedes their own turn's prompt. */
export async function hasWaitingMessageFrom(
  userId: string,
  sessionId: string,
  actorUserId: string,
) {
  return (await listPendingUserMessages(userId, sessionId)).some(
    (message) =>
      // An agent or an event speaks for no person, on whichever route it came.
      !message.byAgent &&
      (message.metadata?.sender.type ?? 'user') === 'user' &&
      (message.actorUserId ?? userId) === actorUserId,
  )
}

/**
 * Put messages a refused turn took back at the front, in their order. With
 * `waiting`, the first one never left the queue: it is replaced where it waits,
 * and not put back if it was taken back meanwhile. With `unlessWaiting`, what
 * already waits (same id or resource event) stays as it is. Throws when the messages
 * that left the queue cannot be confirmed back on it; the ones a removal reaches are
 * then not left there.
 */
export async function requeuePendingAtHead(
  userId: string,
  sessionId: string,
  messages: readonly PendingUserMessage[],
  { waiting = false, unlessWaiting = false } = {},
): Promise<void> {
  if (messages.length === 0) return
  const key = pendingKey(userId, sessionId)
  const waitingId = waiting ? (messages[0]?.id ?? '') : ''

  if (!config.redis.enabled) {
    const queue = localQueues.get(key) ?? []
    const rest = queue.filter((message) => message.id !== waitingId)
    const taken = waitingId && rest.length === queue.length ? messages.slice(1) : messages
    const back = unlessWaiting ? notWaiting(userId, sessionId, rest, taken) : taken

    if (back.length + rest.length > 0) localQueues.set(key, [...back, ...rest])

    return
  }
  const raws = messages.map((message) => JSON.stringify(message))
  const conflicts = await tryRedis((c) =>
    c.eval(
      REQUEUE_SCRIPT,
      2,
      key,
      QUEUED_SESSIONS_KEY,
      queuedSession(userId, sessionId),
      waitingId,
      unlessWaiting ? '1' : '',
      ...raws,
    ),
  )

  if (conflicts !== null) {
    for (const id of Array.isArray(conflicts) ? (conflicts as string[]) : [])
      logConflict(userId, sessionId, id)

    return
  }
  const left = raws.slice(waiting ? 1 : 0)

  // A waiting head never left.
  if (left.length === 0) return
  // No reply is not "not stored": the push may still land. Redis runs the withdraw after it, so
  // a message reported as lost does not run too.
  await tryRedis((c) => Promise.all(left.map((raw) => c.lrem(key, 1, raw))))
  throw notRequeued(userId, sessionId)
}

/** The log carries no content. */
const logConflict = (userId: string, sessionId: string, messageId: string) => {
  logEvent('warn', 'agent.pending_messages.requeue_conflict', {
    user_id: userId,
    session_id: sessionId,
    message_id: messageId,
  })
}

function notWaiting(
  userId: string,
  sessionId: string,
  queue: readonly PendingUserMessage[],
  messages: readonly PendingUserMessage[],
) {
  const events = new Set(queue.map(wakeUpKey).filter(Boolean))

  return messages.filter((message) => {
    const same = queue.find((parked) => parked.id === message.id)

    if (same && differentSend(same, message)) logConflict(userId, sessionId, message.id)

    return !same && !events.has(wakeUpKey(message))
  })
}

/** A message a turn took could not go back: whoever took it must say it will not run. */
function notRequeued(userId: string, sessionId: string): Error {
  logEvent('error', 'agent.pending_messages.requeue_failed', {
    user_id: userId,
    session_id: sessionId,
  })

  return new Error('The message could not be kept in the queue. Send it again.')
}

/**
 * A queued send's turn is over: it takes the message it ran, as it was launched.
 * One the turn put back is stored anew, counted, and stays; one taken back is gone.
 */
export async function takeLaunched(
  userId: string,
  sessionId: string,
  message: PendingUserMessage,
): Promise<void> {
  const key = pendingKey(userId, sessionId)
  const value = JSON.stringify(message)
  const queue = localQueues.get(key) ?? []
  const rest = queue.filter((entry) => JSON.stringify(entry) !== value)

  if (rest.length > 0) localQueues.set(key, rest)
  else localQueues.delete(key)
  await tryRedis((c) => c.lrem(key, 1, value))
}

/**
 * What a starting turn folds in besides its own input: only messages its own
 * sender parked, never an agent's. A channel turn also takes its actor's
 * channel messages, since only it can answer there.
 */
export async function takeTurnQueue(
  userId: string,
  sessionId: string,
  actorUserId: string,
  channelTurn?: boolean,
): Promise<PendingUserMessage[]> {
  const queue = await listPendingUserMessages(userId, sessionId)
  const own = queue.filter(
    (message) =>
      !AGENT_SOURCES.has(message.source) &&
      (message.actorUserId ?? userId) === actorUserId &&
      !message.chat &&
      (channelTurn || isTranscriptMessage(message)),
  )

  return takePendingUserMessages(userId, sessionId, own)
}

const PENDING_PREFIX = 'atlas:agentrun-pending:'

/**
 * One batch of sessions whose queue has a message a turn would start, and the
 * cursor for the next batch. `shared` reads the index all replicas share; without
 * it only this process's in-memory queues are looked at.
 */
export async function scanQueuedSessions(
  cursor: string,
  shared = true,
): Promise<{ cursor: string; sessions: { userId: string; sessionId: string }[] }> {
  const local =
    cursor === '0' ? [...localQueues.keys()].map((key) => key.slice(PENDING_PREFIX.length)) : []
  const page = shared
    ? await tryRedis((c) => c.sscan(QUEUED_SESSIONS_KEY, cursor, 'COUNT', 200))
    : null
  const members = [...new Set([...local, ...(page?.[1] ?? [])])]
  // Every queue of the page in one round trip.
  const stored =
    page && members.length
      ? await tryRedis((c) =>
          members
            .reduce((write, member) => write.lrange(PENDING_PREFIX + member, 0, -1), c.pipeline())
            .exec(),
        )
      : null
  const sessions: { userId: string; sessionId: string }[] = []

  for (const [i, member] of members.entries()) {
    const [userId, ...rest] = member.split(':')
    const sessionId = rest.join(':')

    if (!userId || !sessionId) continue
    const key = pendingKey(userId, sessionId)
    const [error, raw] = stored?.[i] ?? [null, null]
    const read = Array.isArray(raw) && !error

    if (read && raw.length === 0 && !localQueues.has(key)) {
      // Gone: leave the index, unless a queue was stored since the read.
      await tryRedis((c) =>
        c.eval(
          `if redis.call('EXISTS', KEYS[1]) == 0 then return redis.call('SREM', KEYS[2], ARGV[1]) end return 0`,
          2,
          key,
          QUEUED_SESSIONS_KEY,
          member,
        ),
      )
      continue
    }
    const queue = [
      ...(localQueues.get(key) ?? []),
      ...(read ? raw : []).map(parsePending).filter((m) => m !== null),
    ]

    // A queue that could not be read is tried; start() reads it again.
    if ((!read && page) || queueHead(queue, userId).length > 0) sessions.push({ userId, sessionId })
  }

  // Without the index read, start over: the next tick looks at this process's queues again.
  return { cursor: page ? page[0] : '0', sessions }
}

/**
 * A failed turn whose message waits to be sent again is not how the session
 * stands: listed as failed, its chat says "Couldn't reply" and then replies
 * (#9460). A usage limit's hold keeps the failure: another runtime can take over.
 */
export async function withoutResentFailure<
  T extends { phase?: string; label?: string; lastOutcome?: unknown },
>(state: T, session: { userId: string; sessionId: string }): Promise<T> {
  if (state.phase !== 'failed') return state
  const [head] = await listPendingUserMessages(session.userId, session.sessionId).catch(() => [])

  if (!head?.attempts || head.usageHold) return state
  const { label: _label, lastOutcome: _lastOutcome, ...rest } = state

  return { ...rest, phase: 'idle' } as T
}
