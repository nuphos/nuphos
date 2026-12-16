import { ObjectId } from 'mongodb'

import { AppError } from '@/lib/errors'

import { getConversationBySessionId } from '../db'
import { entityLink } from '../entity-link'
import { agentTriggers, isRetiredTriggerShape } from '../trigger-db'

import type { TriggerActorContext } from '../trigger-access'
import type { AgentTrigger, TriggerSource, TriggerSourceContext, TriggerType } from '../trigger-db'

/** Who is performing a trigger mutation, and on whose behalf. */
export type TriggerCallerContext = {
  source: TriggerSource
  sourceContext?: TriggerSourceContext
} & TriggerActorContext

export type CreateTriggerInput = {
  name: string
  triggerType: TriggerType
  cronExpression?: string
  timeZone?: string
  /** Existing conversation every fire is delivered into. Every Trigger has one. */
  targetSessionId: string
  messageTemplate: string
  /** Auto-disable after this time (hourly expiry sweep). */
  expiresAt?: Date
  /** Cron only: switches the Trigger off as its first fire starts, so it runs once. */
  fireOnce?: boolean
  /** Idempotency key: creating again with the same key returns the existing trigger. */
  dedupeKey?: string
  /** Ordinary trigger creation defaults to enabled. */
  enabled?: boolean
  /** Webhook flood guard: min seconds between runs (default from config; 0 disables). */
  minIntervalSeconds?: number
  payloadFilters?: unknown
  /** Composio only: `{ event, credentialId?, config? }`; an omitted `credentialId` picks the only connected account. */
  composio?: unknown
}

export type UpdateTriggerPatch = {
  name?: string
  messageTemplate?: string
  enabled?: boolean
  cronExpression?: string
  timeZone?: string
  minIntervalSeconds?: number
  /** A new expiry, or null to remove it. */
  expiresAt?: Date | null
  /** An empty list removes the rules. */
  payloadFilters?: unknown
  /** Composio only: the event's provider-side settings, replacing the current ones. */
  composioConfig?: unknown
}

/** A Trigger is created in a Task its creator owns, and that Task's owner owns it from then on. */
export async function assertBindableSession(
  sessionId: string,
  teamId: string | undefined,
  ownerUserId: string,
): Promise<void> {
  const target = await getConversationBySessionId(sessionId)

  if (
    !teamId ||
    !target ||
    target.archivedAt ||
    target.teamId !== teamId ||
    target.userId !== ownerUserId
  ) {
    throw new AppError(
      400,
      'invalid_target_session',
      'targetSessionId must be a Task you own in this team',
    )
  }
}

export function validateExpiresAt(expiresAt: Date): void {
  if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) {
    throw new AppError(400, 'invalid_request', 'expiresAt must be a valid date')
  }
  if (expiresAt.getTime() <= Date.now()) {
    throw new AppError(400, 'invalid_request', 'expiresAt must be in the future')
  }
}

export function validateMinInterval(triggerType: TriggerType, seconds: number): void {
  if (triggerType === 'cron') {
    throw new AppError(
      400,
      'invalid_min_interval',
      'minIntervalSeconds is only valid for webhook and composio triggers',
    )
  }
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 86400) {
    throw new AppError(
      400,
      'invalid_min_interval',
      'minIntervalSeconds must be an integer between 0 and 86400',
    )
  }
}

export type SerializedTrigger = ReturnType<typeof serializeTrigger>

/**
 * Fields older rows still carry from the removed provider-wiring, cleanup and
 * Watch Group layers. Nothing reads them anymore; they are kept off the API so
 * no client acts on them.
 */
const RETIRED_TRIGGER_FIELDS = [
  'monitoringIdentity',
  'legacyMonitoringProvider',
  'legacyProviderChecked',
  'watchGroupId',
  'watchGroupPartitionKey',
  'watchGroupMemberKeys',
  'providerWiring',
  'providerWiringFinalizedAt',
  'cleanupStatus',
  'cleanupError',
  'cleanupErrorCode',
  'cleanupStartedAt',
  'cleanupUpdatedAt',
] as const

export function serializeTrigger(trigger: AgentTrigger, exposeSecret = false) {
  const {
    _id,
    webhookSecret,
    dedupeKey: _dedupeKey,
    archiveEpoch: _archiveEpoch,
    executionCredentialAccess: _executionCredentialAccess,
    ...rest
  } = trigger

  for (const field of RETIRED_TRIGGER_FIELDS) delete (rest as Record<string, unknown>)[field]

  // Composio's own ids route events and stay server-side; clients see what it watches.
  const composio = rest.composio && {
    event: rest.composio.event,
    credentialId: rest.composio.credentialId,
    config: rest.composio.config,
  }

  return {
    id: _id?.toString(),
    ...(_id ? entityLink('trigger', _id.toString()) : {}),
    ...rest,
    ...(composio ? { composio } : {}),
    ...(exposeSecret && webhookSecret ? { webhookSecret } : {}),
  }
}

/** Loads a trigger by id for management; retired database-alert rows read as missing. */
export async function findManagedTrigger(_id: ObjectId): Promise<AgentTrigger> {
  const trigger = await agentTriggers().findOne({ _id })

  if (!trigger || isRetiredTriggerShape(trigger)) {
    throw new AppError(404, 'not_found', 'Trigger not found')
  }

  return trigger
}

export function parseTriggerId(triggerId: string): ObjectId {
  if (!ObjectId.isValid(triggerId)) throw new AppError(400, 'invalid_id', 'Invalid triggerId')

  return new ObjectId(triggerId)
}

export function isDuplicateKeyError(err: unknown): boolean {
  return (err as { code?: number })?.code === 11000
}
