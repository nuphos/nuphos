// What an imported routine becomes: a cron or an email and calendar Trigger, or, for an event
// whose account is not connected yet, a memory the Bot keeps to create the Trigger later.
import { composioTriggersConfigured, isComposioTriggerEvent } from '@/lib/composio-triggers'
import { isValidCronExpression } from '@/lib/cron'
import { AppError } from '@/lib/errors'

import type { ImportedBot } from './manifest'

type Routine = ImportedBot['schedules'][number]

/** What kind of Trigger a routine becomes, or nothing when it needs manual setup. */
export function triggerKind({ schedule, timeZone }: Routine) {
  if (schedule.kind === 'cron')
    return isValidCronExpression(schedule.expression)
      ? { triggerType: 'cron' as const, cronExpression: schedule.expression, timeZone }
      : null
  if (schedule.kind !== 'event' || !isComposioTriggerEvent(schedule.event)) return null
  // Without Composio on this server there is nothing to set up later either.
  if (!composioTriggersConfigured()) return null

  return {
    triggerType: 'composio' as const,
    composio: { event: schedule.event, ...(schedule.config ? { config: schedule.config } : {}) },
    ...(schedule.payloadFilters ? { payloadFilters: schedule.payloadFilters } : {}),
  }
}

/** The refusals that leave an event routine waiting for its owner's account, not failed. */
export function waitsForConnection(error: unknown): error is AppError {
  return (
    error instanceof AppError &&
    (error.code === 'composio_credential_required' ||
      error.code === 'composio_credential_ambiguous')
  )
}

/** The routine whole, for the Bot to create once its owner connects the account it watches. */
export function waitingRoutineFact(routine: Routine, prompt: string) {
  const { schedule } = routine

  if (schedule.kind !== 'event') throw new Error('Only an event routine waits for an account')
  const settings = [
    `event ${schedule.event}`,
    ...(schedule.config ? [`config ${JSON.stringify(schedule.config)}`] : []),
    ...(schedule.payloadFilters
      ? [`payloadFilters ${JSON.stringify(schedule.payloadFilters)}`]
      : []),
  ]

  return [
    `Template routine "${routine.name}" is not set up yet: it waits for your owner to connect the account it watches.`,
    'Once that account is connected, create it with your triggers skill, turned off, then ask your owner to turn it on:',
    `type composio, ${settings.join(', ')}.`,
    `Message: ${prompt}`,
  ].join('\n')
}
