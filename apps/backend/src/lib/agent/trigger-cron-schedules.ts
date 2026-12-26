import { isDeepStrictEqual } from 'node:util'

import { CRON_TIME_ZONE, spreadWithinMinute } from '@/lib/cron'

import { agentTriggers, liveTriggerShapeFilter } from './trigger-db'

import type { JobSchedulerJson, Queue } from 'bullmq'

const KEY_PREFIX = 'trigger:'

export const cronScheduleKey = (triggerId: string) => `${KEY_PREFIX}${triggerId}`

function cronSchedule(triggerId: string, cronExpression: string, timeZone = CRON_TIME_ZONE) {
  return {
    key: cronScheduleKey(triggerId),
    // Within the scheduled minute: hourly Triggers otherwise all start at :00:00 together.
    repeat: { pattern: spreadWithinMinute(triggerId, cronExpression), tz: timeZone },
    name: 'run-trigger',
    template: {
      data: { triggerId },
      opts: { attempts: 1, removeOnComplete: 100, removeOnFail: 50 },
    },
  }
}

export async function scheduleCron(
  queue: Queue,
  triggerId: string,
  cronExpression: string,
  timeZone?: string,
): Promise<void> {
  const { key, repeat, name, template } = cronSchedule(triggerId, cronExpression, timeZone)

  await queue.upsertJobScheduler(key, repeat, { name, ...template })
}

const enabledCronTriggers = () =>
  agentTriggers()
    .find({ ...liveTriggerShapeFilter, triggerType: 'cron', enabled: true })
    .toArray()

/**
 * Makes the queue's cron schedules match the enabled cron Triggers. Commands go out together:
 * one at a time, a slow Redis kept the backend from listening until its liveness probe killed it.
 */
export async function syncCronSchedules(queue: Queue) {
  // Before the Triggers, so one created meanwhile is not taken for an orphan.
  const existing = new Map(
    (await queue.getJobSchedulers())
      .filter(({ key }) => key.startsWith(KEY_PREFIX))
      .map((scheduler) => [scheduler.key, scheduler]),
  )
  const cronTriggers = await enabledCronTriggers()

  const updated = await Promise.all(
    cronTriggers.map(async ({ _id, cronExpression, timeZone }) => {
      if (!cronExpression) return false
      const id = String(_id)
      const schedule = cronSchedule(id, cronExpression, timeZone)

      if (await isScheduled(queue, schedule, existing.get(schedule.key))) return false
      await scheduleCron(queue, id, cronExpression, timeZone)

      return true
    }),
  )

  // Read again: another replica may have enabled and scheduled one since.
  for (const { _id } of await enabledCronTriggers()) existing.delete(cronScheduleKey(String(_id)))
  // What is left has no Trigger row, or one that is no longer an enabled cron.
  await Promise.all([...existing.keys()].map((key) => queue.removeJobScheduler(key)))

  return {
    cronTriggerCount: cronTriggers.length,
    scheduledCount: updated.filter(Boolean).length,
    removedOrphanCount: existing.size,
  }
}

/** Unchanged with its next fire still queued. An upsert would drop that fire if it is overdue. */
async function isScheduled(
  queue: Queue,
  { key, repeat, name, template }: ReturnType<typeof cronSchedule>,
  existing: JobSchedulerJson | undefined,
): Promise<boolean> {
  if (!existing?.next) return false
  const { pattern, tz } = existing

  if (!isDeepStrictEqual({ pattern, tz }, repeat) || existing.name !== name) return false
  if (!isDeepStrictEqual(existing.template, template)) return false
  const state = await queue.getJobState(`repeat:${key}:${String(existing.next)}`)

  return state === 'delayed' || state === 'waiting' || state === 'active'
}
