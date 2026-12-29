import { ObjectId } from 'mongodb'

import { parseUtcCron } from '@/lib/cron'
import { logError, logEvent } from '@/lib/observability'
import { notifyNudge } from '@/lib/push/notify'

import { parseSystemSenderOrigin } from './message-system-sender'
import { agentTriggers, liveTriggerShapeFilter, triggerConfigRevisionFilter } from './trigger-db'

import type { MessageMetadata } from './message-metadata'
import type { AgentTrigger } from './trigger-db'
import type { Collection } from 'mongodb'

/** A fire counts as missed only once it is this overdue, so a slow queue is not reported. */
export const MISSED_RUN_GRACE_MS = 15 * 60 * 1000
const SWEEP_INTERVAL_MS = 5 * 60 * 1000

/** The latest scheduled time at or before `at`, or null for an unparseable schedule. */
function latestOccurrenceAtOrBefore(
  cronExpression: string,
  timeZone: string | undefined,
  at: Date,
): Date | null {
  try {
    // prev() is strictly earlier than its start, so start one second after `at`.
    const start = new Date(Math.floor(at.getTime() / 1000) * 1000 + 1000)

    return parseUtcCron(cronExpression, start, timeZone).prev().toDate()
  } catch {
    return null
  }
}

/**
 * The scheduled time of a fire that was due and never happened, else null.
 *
 * `legacyFloor` covers rows that predate `lastFiredAt`: their `lastRunAt` is
 * written only when a turn succeeds, so a failed or still-running last turn
 * looks like a miss. Until such a row fires once under the new code, only
 * fires due after `legacyFloor` (when this process started) can be reported.
 */
export function findMissedRun(
  trigger: Pick<
    AgentTrigger,
    | 'enabled'
    | 'triggerType'
    | 'cronExpression'
    | 'timeZone'
    | 'expiresAt'
    | 'createdAt'
    | 'updatedAt'
    | 'lastFiredAt'
    | 'lastRunAt'
  >,
  now: Date,
  legacyFloor: Date,
): Date | null {
  if (!trigger.enabled || trigger.triggerType !== 'cron' || !trigger.cronExpression) return null
  if (trigger.expiresAt && trigger.expiresAt.getTime() <= now.getTime()) return null
  const expected = latestOccurrenceAtOrBefore(
    trigger.cronExpression,
    trigger.timeZone,
    new Date(now.getTime() - MISSED_RUN_GRACE_MS),
  )

  if (!expected) return null
  // A new or just-edited schedule never reports a fire it was not yet running for.
  const scheduleSince = Math.max(trigger.createdAt.getTime(), trigger.updatedAt.getTime())

  if (expected.getTime() < scheduleSince) return null
  if (!trigger.lastFiredAt && expected.getTime() < legacyFloor.getTime()) return null
  const lastFire = trigger.lastFiredAt ?? trigger.lastRunAt

  if (lastFire && lastFire.getTime() >= expected.getTime()) return null

  return expected
}

function describeDueTime(expected: Date, timeZone = 'UTC'): string {
  // sv-SE renders year-month-day then 24-hour time, a stable shape for any reader.
  const formatted = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(expected)

  return `${formatted} (${timeZone})`
}

export type MissedRunSweepDeps = {
  triggers: Pick<Collection<AgentTrigger>, 'find' | 'findOneAndUpdate'>
  notify: typeof notifyNudge
}

/**
 * Claims one missed occurrence and says whether it opened an outage. The
 * filter re-checks what the decision rested on (configuration revision, no
 * fire since), so an edit or fire that landed meanwhile, or another
 * replica's claim of the same occurrence, matches nothing.
 */
async function claimMissedRun(
  trigger: AgentTrigger,
  expected: Date,
  deps: MissedRunSweepDeps,
): Promise<boolean> {
  const before = await deps.triggers.findOneAndUpdate(
    {
      _id: trigger._id,
      enabled: true,
      missedRunAt: { $ne: expected },
      $and: [
        triggerConfigRevisionFilter(trigger.configRevision ?? 0),
        { $or: [{ lastFiredAt: { $exists: false } }, { lastFiredAt: { $lt: expected } }] },
      ],
    },
    { $set: { missedRunAt: expected } },
    { returnDocument: 'before', projection: { missedRunAt: 1 } },
  )

  if (!before || before.missedRunAt) return false
  alertMissedRun(trigger, expected, deps.notify)

  return true
}

/** Why a fire counts as missed: it never ran, or a restart cut it off after it ran a tool. */
export type DroppedFireCause = 'did-not-run' | 'cut-off-after-tools'

/** Tells the owner a run was missed. Callers alert once per outage. */
function alertMissedRun(
  trigger: AgentTrigger,
  expected: Date,
  notify: typeof notifyNudge,
  cause: DroppedFireCause = 'did-not-run',
  reason?: string,
): void {
  logEvent('warn', 'agent.trigger.missed_run', {
    trigger_id: trigger._id?.toString(),
    team_id: trigger.teamId,
    expected_at: expected.toISOString(),
    ...(reason ? { reason } : {}),
  })
  if (trigger.targetSessionId && trigger.teamId) {
    const due = describeDueTime(expected, trigger.timeZone)
    const cutOff = cause === 'cut-off-after-tools'

    notify([trigger.userId], {
      sessionId: trigger.targetSessionId,
      teamId: trigger.teamId,
      title: cutOff ? 'Trigger run cut off' : 'Trigger missed a run',
      // A cut-off fire ran its tools, so running it again may repeat what they did.
      body: cutOff
        ? `${trigger.name} started at ${due} and a restart cut it off after it ran tools. Check what it did before running it again.`
        : [`${trigger.name} was due at ${due} and did not run.`, reason].filter(Boolean).join(' '),
    })
  }
}

/** The Trigger a message is a fire of, if it is one. */
export function triggerIdOf(message: { source?: string; metadata?: Partial<MessageMetadata> }) {
  const id = message.metadata?.sender?.id

  if (message.source !== 'agent.resource' || !id) return
  const origin = parseSystemSenderOrigin(id)

  if (origin.kind !== 'trigger') return

  return ObjectId.isValid(origin.triggerId) ? origin.triggerId : undefined
}

export type TriggerRunDeps = {
  triggers: Pick<Collection<AgentTrigger>, 'updateOne' | 'findOneAndUpdate'>
  notify: typeof notifyNudge
}

export const runDeps = (): TriggerRunDeps => ({ triggers: agentTriggers(), notify: notifyNudge })

/** A fire's turn ran: the Trigger ran, and any outage or run of failures it was in is over. */
export async function recordTriggerRan(triggerId: string, deps = runDeps()): Promise<void> {
  await deps.triggers.updateOne(
    { _id: new ObjectId(triggerId) },
    { $set: { lastRunAt: new Date() }, $unset: { missedRunAt: '', failedRunCount: '' } },
  )
}

/**
 * A fire reached the worker and was dropped because its computer stayed
 * offline: a missed run like one that never fired. Only the first of an outage
 * finds no earlier `missedRunAt` and alerts; the run that ends it clears it.
 * `cause` picks what the owner is told, and `reason` adds why.
 */
export async function recordDroppedFire(
  triggerId: string,
  firedAt: Date,
  deps = runDeps(),
  cause: DroppedFireCause = 'did-not-run',
  reason?: string,
): Promise<void> {
  const before = await deps.triggers.findOneAndUpdate(
    { _id: new ObjectId(triggerId), enabled: true },
    { $set: { missedRunAt: firedAt } },
    { returnDocument: 'before' },
  )

  if (before && !before.missedRunAt) alertMissedRun(before, firedAt, deps.notify, cause, reason)
}

/**
 * Keeps `missedRunAt` at the latest missed fire, claimed once per occurrence
 * across replicas, and alerts once per outage: only the claim that finds no
 * earlier `missedRunAt` notifies. A run clears it, so the next outage alerts
 * again. One failing row is logged and skipped. Returns the alerts raised.
 */
export async function sweepMissedTriggerRuns(
  legacyFloor: Date,
  now = new Date(),
  deps: MissedRunSweepDeps = { triggers: agentTriggers(), notify: notifyNudge },
): Promise<number> {
  // A trigger that fired within the grace period cannot have missed a fire that is due
  // only after it, so only the rest are worth a cron parse.
  const candidates = await deps.triggers
    .find({
      ...liveTriggerShapeFilter,
      triggerType: 'cron',
      enabled: true,
      $or: [
        { lastFiredAt: { $exists: false } },
        { lastFiredAt: { $lt: new Date(now.getTime() - MISSED_RUN_GRACE_MS) } },
      ],
    })
    .toArray()
  let alerted = 0

  for (const trigger of candidates) {
    // A cron parse takes milliseconds; yielding between rows keeps a long list
    // from holding the event loop (and every Redis reply behind it) in one go.
    await new Promise((resolve) => setImmediate(resolve))
    try {
      const expected = findMissedRun(trigger, now, legacyFloor)

      if (trigger._id && expected && (await claimMissedRun(trigger, expected, deps))) alerted += 1
    } catch (err) {
      logError('agent.trigger.missed_run_failed', err, { trigger_id: trigger._id?.toString() })
    }
  }

  return alerted
}

export type Delivered = { source?: string; metadata?: MessageMetadata; receivedAt: string }

/** The fires among the messages of a turn that ran. */
export async function recordFiresRan(messages: readonly Delivered[]): Promise<void> {
  for (const id of new Set(messages.flatMap((message) => triggerIdOf(message) ?? [])))
    await recordTriggerRan(id)
}

/**
 * The fires among the messages of a turn that a restart cut off after a tool ran. The turn ran,
 * so `recordFiresRan` counted it, but it is not run again: a dropped fire the owner hears of once
 * and the next good run clears.
 */
export async function recordFiresDropped(messages: readonly Delivered[]): Promise<void> {
  for (const message of messages) {
    const id = triggerIdOf(message)

    if (!id) continue
    try {
      await recordDroppedFire(id, new Date(message.receivedAt), runDeps(), 'cut-off-after-tools')
    } catch (err) {
      // The requeue of the rest of the batch must not wait on one failed write.
      logError('agent.trigger.dropped_fire_record_failed', err, { trigger_id: id })
    }
  }
}

let sweepTimer: ReturnType<typeof setInterval> | undefined
let sweeping = false

/** Plain in-process interval, deliberately not a queue job: a stuck queue must not silence it. */
export function startMissedRunDetector(): void {
  if (sweepTimer) return
  const startedAt = new Date()

  sweepTimer = setInterval(() => {
    if (sweeping) return
    sweeping = true
    sweepMissedTriggerRuns(startedAt)
      .catch((err: unknown) => {
        logError('agent.trigger.missed_run_sweep_failed', err)
      })
      .finally(() => {
        sweeping = false
      })
  }, SWEEP_INTERVAL_MS)
  sweepTimer.unref()
}

export function stopMissedRunDetector(): void {
  if (sweepTimer) clearInterval(sweepTimer)
  sweepTimer = undefined
}
