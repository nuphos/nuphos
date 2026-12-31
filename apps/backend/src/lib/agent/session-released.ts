import { randomUUID } from 'node:crypto'

import { isUpstreamRateLimit } from '@/lib/claude-code-preview/acp-refusal-notice'
import { AppError } from '@/lib/errors'
import { isShuttingDown } from '@/lib/lifecycle'
import { logError, logEvent } from '@/lib/observability'
import { claimRun } from '@/lib/redis'

import { getConversationBySessionId } from './db'
import { enqueuePendingUserMessage } from './pending-messages'
import {
  hasQueuedTranscriptMessage,
  requeuePendingAtHead,
  scanQueuedSessions,
} from './pending-queue'

import type { PendingUserMessage } from './pending-message-types'

// Not ours to page on: the provider's rate limit clears on its own, and a removed or unshared
// runtime is its owner's to restore.
export const isOwnersOrProvidersToClear = (error: unknown): boolean =>
  isUpstreamRateLimit(error) || (error instanceof AppError && error.code === 'runtime_not_found')

type QueuedTurnStarter = (userId: string, sessionId: string, released: boolean) => Promise<void>

// Installed at boot: the run locks that call this must not import the turn graph.
let startQueuedTurn: QueuedTurnStarter | null = null

export function installQueuedTurnStarter(start: QueuedTurnStarter | null): void {
  startQueuedTurn = start
}

const MIN_RETRY_MS = 2_000
const MAX_RETRY_MS = 30_000
const QUICK_REFUSALS = 3
const REFUSED_WAIT_MS = 5 * 60_000
const OWN_RELEASE_MS = 5_000
// A reset can come early (a raised limit) with nothing to release the queue; look hourly.
const USAGE_WAIT_MS = 60 * 60_000
const backoff = new Map<string, { timer?: ReturnType<typeof setTimeout>; delayMs: number }>()
const backoffKey = (userId: string, sessionId: string) => `${userId}:${sessionId}`

function start(userId: string, sessionId: string, released = false): void {
  const run = startQueuedTurn

  // A draining replica cannot start a run; the queue waits for the next turn.
  if (!run || isShuttingDown()) return
  void (async () => {
    if (await hasQueuedTranscriptMessage(userId, sessionId)) await run(userId, sessionId, released)
  })().catch(async (error: unknown) => {
    const fields = { user_id: userId, session_id: sessionId }

    // Expected, and already reported to whoever sent the messages (runTurn).
    if (error instanceof AppError && error.code === 'runtime_offline')
      logEvent('warn', 'agent.pending_messages.queued_turn_offline', fields)
    // A move holds the session and refuses it for now; its own release starts the queue there.
    else if (error instanceof AppError && error.code === 'runtime_not_accepting_message')
      logEvent('info', 'agent.pending_messages.queued_turn_moving', fields)
    else {
      // Best effort: a failed lookup must not hide the failure being logged.
      const team = await getConversationBySessionId(sessionId).catch(() => null)

      logError(
        'agent.pending_messages.queued_turn_failed',
        error,
        { ...fields, team_id: team?.teamId },
        isOwnersOrProvidersToClear(error) ? 'warn' : 'error',
      )
    }
  })
}

/**
 * A session's run or claim was let go. Whatever was queued behind it starts
 * the next turn. Both locks call this, and only the last one to go can claim.
 * While a retry is scheduled, that retry starts it instead. `released` is false
 * when nothing was let go (a message joined an idle queue): a head waiting out a
 * refusal keeps waiting.
 */
export function sessionReleased(userId: string, sessionId: string, released = true): void {
  if (!backoff.get(backoffKey(userId, sessionId))?.timer) start(userId, sessionId, released)
}

/** The queue could not run now. Look again later, waiting longer each time. */
export function retryQueuedTurn(userId: string, sessionId: string): void {
  const key = backoffKey(userId, sessionId)
  const entry = backoff.get(key)

  if (entry?.timer) return
  const delayMs = Math.min((entry?.delayMs ?? MIN_RETRY_MS / 2) * 2, MAX_RETRY_MS)
  const timer = setTimeout(() => {
    backoff.set(key, { delayMs })
    start(userId, sessionId)
  }, delayMs)

  timer.unref()
  backoff.set(key, { timer, delayMs })
}

/** A queued turn started or the queue emptied: the next wait starts short again. */
export function queuedTurnSettled(userId: string, sessionId: string): void {
  const key = backoffKey(userId, sessionId)

  if (!backoff.get(key)?.timer) backoff.delete(key)
}

/**
 * A turn took these messages and could not run them. They go back to the
 * front, each counted, and the queue retries after a wait rather than on the
 * release that follows. Only the head's count sets that wait. A head held by
 * the usage limit says so, with its reset when known, until its next try.
 * `waiting` when the head never left the queue (requeuePendingAtHead).
 * `offlineSince` only from a try that found the computer away or the account
 * lookup failing: any other try got past both, so an earlier wait is over.
 */
export async function requeueTurnQueue(
  userId: string,
  sessionId: string,
  carried: PendingUserMessage[],
  queued?: PendingUserMessage,
  {
    usage,
    waiting = false,
    offlineSince,
  }: {
    usage?: NonNullable<PendingUserMessage['usageHold']> | false
    waiting?: boolean
    offlineSince?: string
  } = {},
): Promise<void> {
  const behind = carried.map((entry) => ({ ...entry, offlineSince: undefined }))

  if (!queued) {
    for (const entry of behind) {
      // The one already waiting under this id stays. The log carries no content.
      if ((await enqueuePendingUserMessage(userId, sessionId, entry)) === 'conflict')
        logEvent('warn', 'agent.pending_messages.requeue_conflict', {
          user_id: userId,
          session_id: sessionId,
          message_id: entry.id,
        })
    }

    return
  }
  // A try that found the computer away is no refusal: the count starts over.
  const attempts = offlineSince ? 1 : (queued.attempts ?? 0) + 1
  const now = Date.now()
  // Each try reads the whole history. A runtime still refusing after a few quick
  // ones is busy for minutes, so every replica's backstop and retry wait it out.
  // A known end of the wait, such as a usage reset, is waited out from the first try.
  const waited = attempts >= QUICK_REFUSALS
  const reset = Math.min(Date.parse((usage || undefined)?.until ?? ''), now + USAGE_WAIT_MS)
  const resetAhead = reset > now
  // Out of usage with no reset ahead, each wait doubles, up to the hourly look. Only
  // such refusals in a row count, not the busy tries or known resets before them.
  const unknownTries = usage && !resetAhead ? (queued.usageHold?.unknownTries ?? 0) + 1 : 0
  const doublings = Math.max(0, unknownTries - QUICK_REFUSALS)
  const wait = Math.min(REFUSED_WAIT_MS * 2 ** doublings, USAGE_WAIT_MS)
  const retryAfter = resetAhead
    ? new Date(reset).toISOString()
    : (waited && new Date(now + wait).toISOString()) || undefined

  // A refused turn already closed its stream with `queued` + `atlas-stream-done`,
  // and clients ignore any activeRun whose streamId already ended. Rotate the
  // queued item's streamId in place so queue routes, the reorder guard, activeRun,
  // and the retry run all share one fresh stream id.
  const chat = queued.chat ? { ...queued.chat, streamId: randomUUID() } : undefined

  // A waiting head is the backstop's to start, or a release's.
  if (!retryAfter) retryQueuedTurn(userId, sessionId)
  // Counted, each one runs on the retry even if the refused turn's copy is still stored (turn-history).
  await requeuePendingAtHead(
    userId,
    sessionId,
    [
      {
        ...queued,
        ...(chat ? { chat } : {}),
        attempts,
        retryAfter,
        refusedAt: retryAfter && new Date(now).toISOString(),
        usageHold: usage ? { ...usage, ...(unknownTries && { unknownTries }) } : undefined,
        offlineSince,
      },
      ...behind.map((entry) => ({ ...entry, attempts: (entry.attempts ?? 0) + 1 })),
    ],
    waiting,
  )
}

/**
 * Whether the queue's head is waiting out a runtime that kept refusing it. A
 * release means the runtime is free, except the refused turn's own releases
 * (its run's and its claim's), which come in the moments after the refusal.
 */
export function waitingOutRefusal(head: PendingUserMessage | undefined, released: boolean) {
  const until = Date.parse(head?.retryAfter ?? '')
  // A head stored before \`refusedAt\` waited a fixed time.
  const refusedAt = Date.parse(head?.refusedAt ?? '') || until - REFUSED_WAIT_MS

  return until > Date.now() && (!released || Date.now() - refusedAt < OWN_RELEASE_MS)
}

// A rollout drops in-process retries. This re-finds queues nothing else will
// start, at most once per session per interval and never while a retry waits.
const BACKSTOP_MS = 10_000
const lastBackstop = new Map<string, number>()

// Under the 2 s handoff tick, so each tick one replica reads the shared index.
const SWEEP_CLAIM_MS = 1_500

/** Called on a periodic tick: start one batch of the queues left waiting. */
export async function sweepQueuedSessions(cursor: string): Promise<string> {
  const shared = await claimRun('atlas:agentrun-pending-sweep', SWEEP_CLAIM_MS)
  const page = await scanQueuedSessions(cursor, shared)
  const now = Date.now()

  if (lastBackstop.size > 10_000) lastBackstop.clear()
  for (const { userId, sessionId } of page.sessions) {
    const key = backoffKey(userId, sessionId)

    if (backoff.get(key)?.timer || now - (lastBackstop.get(key) ?? 0) < BACKSTOP_MS) continue
    lastBackstop.set(key, now)
    start(userId, sessionId)
  }

  return page.cursor
}
