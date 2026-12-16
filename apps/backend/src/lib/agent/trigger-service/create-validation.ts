import { isValidTimeZone } from '@/lib/cron'
import { AppError } from '@/lib/errors'

import { TRIGGER_TYPES } from '../trigger-db'

import type { CreateTriggerInput } from './shared'

export function validateCreateTriggerShape(input: CreateTriggerInput): void {
  if (
    input.timeZone !== undefined &&
    (input.triggerType !== 'cron' || !isValidTimeZone(input.timeZone))
  )
    throw new AppError(400, 'invalid_request', 'timeZone must be an IANA zone for a cron Trigger')
  if (
    input.fireOnce !== undefined &&
    (typeof input.fireOnce !== 'boolean' || input.triggerType !== 'cron')
  )
    throw new AppError(400, 'invalid_request', 'fireOnce is a boolean for a cron Trigger')
  if (!(TRIGGER_TYPES as readonly string[]).includes(input.triggerType)) {
    throw new AppError(
      400,
      'invalid_request',
      'triggerType must be "cron", "webhook" or "composio"',
    )
  }
  if ((input.triggerType === 'composio') !== (input.composio !== undefined))
    throw new AppError(
      400,
      'invalid_request',
      'composio is required for, and only for, a composio Trigger',
    )
}
