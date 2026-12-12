import { parseComposioTriggerConfig } from '@/lib/composio-triggers'
import { CRON_TIME_ZONE, isValidCronExpression, isValidTimeZone } from '@/lib/cron'
import { AppError } from '@/lib/errors'

import { assertTriggerAccess } from '../trigger-access'
import { agentTriggers, triggerConfigRevisionFilter } from '../trigger-db'
import { changedBy, writeTrigger } from '../trigger-history'
import { parsePayloadFilters } from '../trigger-payload-filter'
import { scheduleCronTrigger, unscheduleCronTrigger } from '../trigger-scheduler'

import { assertComposioBindingCurrent, startComposioInstance } from './composio'
import {
  releaseComposioInstance,
  releaseComposioInstanceLocked,
  withComposioInstanceLock,
} from './composio-instance'
import { assertTriggerCreationQuota } from './quota'
import {
  findManagedTrigger,
  parseTriggerId,
  serializeTrigger,
  validateExpiresAt,
  validateMinInterval,
} from './shared'
import { rollbackTriggerUpdate } from './update-rollback'

import type { TriggerActor } from '../trigger-access'
import type { AgentTrigger } from '../trigger-db'
import type { SerializedTrigger, UpdateTriggerPatch } from './shared'
import type { UpdateFilter } from 'mongodb'

/**
 * Patch name / messageTemplate / enabled / cronExpression / expiresAt. The MongoDB write
 * owns the revision fence; scheduler side effects run only after it succeeds
 * and the row is rolled back if reconciliation fails.
 */
export async function updateTrigger(
  triggerId: string,
  actor: TriggerActor,
  patch: UpdateTriggerPatch,
): Promise<SerializedTrigger> {
  const _id = parseTriggerId(triggerId)
  const trigger = await findManagedTrigger(_id)

  if (
    patch.timeZone !== undefined &&
    (trigger.triggerType !== 'cron' || !isValidTimeZone(patch.timeZone))
  )
    throw new AppError(400, 'invalid_request', 'timeZone must be an IANA zone for a cron Trigger')

  await assertTriggerAccess(trigger, actor, 'manage')

  const nextName =
    typeof patch.name === 'string' && patch.name.trim()
      ? patch.name.trim().slice(0, 100)
      : trigger.name
  const nextMessageTemplate =
    typeof patch.messageTemplate === 'string' && patch.messageTemplate.trim()
      ? patch.messageTemplate.trim()
      : trigger.messageTemplate
  const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : trigger.enabled

  // A row stored before Triggers needed a Task has nowhere to run; it stays off.
  if (nextEnabled && !trigger.targetSessionId) {
    throw new AppError(
      400,
      'trigger_target_session_required',
      'This Trigger has no Task to run in; create a new one in a Task instead',
    )
  }

  // Turning a Trigger back on takes a quota slot back, the same as creating one.
  if (nextEnabled && !trigger.enabled) {
    await assertTriggerCreationQuota({
      userId: trigger.userId,
      teamId: trigger.teamId,
    })
  }

  if (patch.minIntervalSeconds !== undefined) {
    validateMinInterval(trigger.triggerType, patch.minIntervalSeconds)
  }
  const nextFilters =
    patch.payloadFilters === undefined
      ? trigger.payloadFilters
      : parsePayloadFilters(trigger.triggerType, patch.payloadFilters, trigger.composio?.event)
  let nextCronExpression = trigger.cronExpression

  if (trigger.triggerType === 'cron' && typeof patch.cronExpression === 'string') {
    if (!isValidCronExpression(patch.cronExpression)) {
      throw new AppError(400, 'invalid_request', 'Invalid cronExpression')
    }
    nextCronExpression = patch.cronExpression.trim()
  }

  const nextComposioConfig =
    trigger.composio && patch.composioConfig !== undefined
      ? parseComposioTriggerConfig(trigger.composio.event, patch.composioConfig)
      : trigger.composio?.config

  if (patch.composioConfig !== undefined && !trigger.composio) {
    throw new AppError(400, 'invalid_request', 'composioConfig is only valid for composio triggers')
  }
  const composioConfigChanged =
    JSON.stringify(nextComposioConfig ?? {}) !== JSON.stringify(trigger.composio?.config ?? {})
  const nameChanged = nextName !== trigger.name
  const messageTemplateChanged = nextMessageTemplate !== trigger.messageTemplate
  const cronChanged = nextCronExpression !== trigger.cronExpression
  const nextTimeZone = patch.timeZone ?? trigger.timeZone ?? CRON_TIME_ZONE
  const timeZoneChanged = nextTimeZone !== (trigger.timeZone ?? CRON_TIME_ZONE)
  const minIntervalChanged =
    patch.minIntervalSeconds !== undefined &&
    patch.minIntervalSeconds !== trigger.minIntervalSeconds
  const filtersChanged =
    JSON.stringify(nextFilters ?? []) !== JSON.stringify(trigger.payloadFilters ?? [])
  const quietChanged =
    patch.quietWhenNoPost !== undefined &&
    patch.quietWhenNoPost !== Boolean(trigger.quietWhenNoPost)
  const enabledChanged = nextEnabled !== trigger.enabled
  const expiresAtChanged =
    patch.expiresAt !== undefined && patch.expiresAt?.getTime() !== trigger.expiresAt?.getTime()
  const substantiveChanged =
    messageTemplateChanged ||
    cronChanged ||
    timeZoneChanged ||
    minIntervalChanged ||
    expiresAtChanged ||
    filtersChanged ||
    composioConfigChanged

  if (expiresAtChanged && patch.expiresAt) validateExpiresAt(patch.expiresAt)

  if (!quietChanged && !nameChanged && !enabledChanged && !substantiveChanged) {
    return serializeTrigger(trigger)
  }

  const currentConfigRevision = trigger.configRevision ?? 0
  const previousInstanceId = trigger.composio?.triggerInstanceId
  const startsInstance =
    trigger.composio !== undefined &&
    nextEnabled &&
    (enabledChanged || composioConfigChanged || !previousInstanceId)
  let nextComposio = trigger.composio && { ...trigger.composio, config: nextComposioConfig ?? {} }

  // A paused Trigger holds no instance: turning it back on always starts one.
  if (nextComposio && !nextEnabled && (enabledChanged || composioConfigChanged)) {
    const { triggerInstanceId: _released, ...rest } = nextComposio

    nextComposio = rest
  }
  if (startsInstance && nextComposio) await assertComposioBindingCurrent(nextComposio, trigger)

  // Started before the write, which stores its id. Both share the instance's lock, so a
  // Trigger releasing the same instance meanwhile sees this one hold it.
  const persist = async () => {
    if (startsInstance && nextComposio)
      nextComposio = await startComposioInstance(nextComposio, trigger)
    const composioChanged = JSON.stringify(nextComposio) !== JSON.stringify(trigger.composio)
    const $set: Partial<AgentTrigger> & { updatedAt: Date } = {
      updatedAt: new Date(),
      ...(nameChanged ? { name: nextName } : {}),
      ...(messageTemplateChanged ? { messageTemplate: nextMessageTemplate } : {}),
      ...(enabledChanged ? { enabled: nextEnabled } : {}),
      ...(quietChanged ? { quietWhenNoPost: patch.quietWhenNoPost } : {}),
      ...(cronChanged && nextCronExpression ? { cronExpression: nextCronExpression } : {}),
      ...(timeZoneChanged ? { timeZone: nextTimeZone } : {}),
      ...(minIntervalChanged ? { minIntervalSeconds: patch.minIntervalSeconds } : {}),
      ...(expiresAtChanged && patch.expiresAt ? { expiresAt: patch.expiresAt } : {}),
      ...(filtersChanged && nextFilters?.length ? { payloadFilters: nextFilters } : {}),
      ...(composioChanged && nextComposio ? { composio: nextComposio } : {}),
    }
    const updated: AgentTrigger = {
      ...trigger,
      ...$set,
      configRevision: currentConfigRevision + 1,
    }

    if (expiresAtChanged && patch.expiresAt === null) delete updated.expiresAt

    // Re-assert the revision in the same write, so an update that raced another
    // edit or a deletion cannot apply on top of it.
    const update: UpdateFilter<AgentTrigger> = { $set }
    const $unset: Record<string, true> = {}

    // A missed-run marker belongs to the schedule it was raised for.
    if (cronChanged || timeZoneChanged || enabledChanged) $unset.missedRunAt = true
    // The reason it was paused for, which its owner has now acted on.
    if (enabledChanged && nextEnabled) $unset.executionAuthorizationError = true
    if (expiresAtChanged && patch.expiresAt === null) $unset.expiresAt = true
    if (filtersChanged && !nextFilters?.length) $unset.payloadFilters = true
    if (Object.keys($unset).length > 0) {
      update.$unset = $unset
    }
    update.$inc = { configRevision: 1 }
    const written = await writeTrigger(
      { before: trigger, after: updated, by: changedBy(actor) },
      async (session) =>
        (
          await agentTriggers().updateOne(
            { _id, ...triggerConfigRevisionFilter(currentConfigRevision) },
            update,
            { session },
          )
        ).matchedCount > 0,
    )

    if (!written && startsInstance && nextComposio?.triggerInstanceId !== previousInstanceId)
      await releaseComposioInstanceLocked(nextComposio)

    return { written, updated }
  }
  const { written, updated } =
    startsInstance && nextComposio
      ? await withComposioInstanceLock(nextComposio, persist)
      : await persist()

  if (!written) {
    const current = await agentTriggers().findOne({ _id })

    throw new AppError(
      current ? 409 : 404,
      current ? 'trigger_changed' : 'not_found',
      current
        ? 'Trigger configuration changed concurrently; reload it and retry'
        : 'Trigger not found',
    )
  }

  // Its old instance, when the new config made another, or the one it just stopped using.
  if (previousInstanceId && previousInstanceId !== updated.composio?.triggerInstanceId)
    await releaseComposioInstance(trigger.composio, _id)

  const reconcileCron =
    trigger.triggerType === 'cron' && (cronChanged || timeZoneChanged || enabledChanged)

  try {
    if (reconcileCron) {
      const expression = updated.cronExpression

      if (updated.enabled && expression)
        await scheduleCronTrigger(triggerId, expression, updated.timeZone)
      else await unscheduleCronTrigger(triggerId)

      // If the row was deleted or changed while BullMQ was updating, the
      // other write wins: remove any schedule this call may just have created.
      const stillCurrent = await agentTriggers().findOne(
        { _id, ...triggerConfigRevisionFilter(currentConfigRevision + 1) },
        { projection: { _id: 1 } },
      )

      if (!stillCurrent) {
        await unscheduleCronTrigger(triggerId)
        throw new AppError(
          409,
          'trigger_changed',
          'Trigger changed concurrently; reload it and retry',
        )
      }
    }
  } catch (err) {
    await rollbackTriggerUpdate({
      _id,
      triggerId,
      trigger,
      updated,
      currentConfigRevision,
      reconcileCron,
    })
    throw err
  }

  return serializeTrigger(updated)
}
