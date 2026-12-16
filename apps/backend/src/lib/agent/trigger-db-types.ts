import type { AgentCredentialAccess } from './db'
import type { ComposioTriggerConfig, ComposioTriggerEvent } from '@/lib/composio-triggers'
import type { TriggerCredentialMode } from './trigger-credential-access'
import type { PayloadFilter } from './trigger-payload-filter'
import type { ObjectId } from 'mongodb'

export const TRIGGER_TYPES = ['cron', 'webhook', 'composio'] as const

export type TriggerType = (typeof TRIGGER_TYPES)[number]

/**
 * A Trigger woken by a Composio event on its owner's own Gmail or Google
 * Calendar. Routed by `triggerInstanceId`, and only while the event's
 * connected account is still `connectedAccountId`, the account of the owner's
 * Personal Credential `credentialId`.
 */
export type ComposioTriggerBinding = {
  event: ComposioTriggerEvent
  credentialId: string
  connectedAccountId: string
  config: ComposioTriggerConfig
  /** Composio's id for the instance; absent until it is first created. */
  triggerInstanceId?: string
}

/**
 * Who created the trigger. 'user' = the desktop/web UI (and legacy rows with
 * no value), 'agent' = the removed agent trigger tools. 'agent' and
 * 'automation' have no current writer; they stay readable for stored rows.
 */
export type TriggerSource = 'user' | 'agent' | 'automation'
export type TriggerExecutionAuthorizationStatus = 'unchecked' | 'valid' | 'invalid'

export type TriggerSourceContext = {
  /** Agent conversation that created the trigger (jump back to the journal). */
  sessionId?: string
}

export type AgentTrigger = {
  _id?: ObjectId
  /**
   * Owner of the Task the Trigger belongs to, copied when it is created there.
   * The Trigger runs as this user and only this user may change it.
   */
  userId: string
  teamId?: string
  /**
   * `all` resolves the principal's credentials at run time; `selected` pins
   * the scope in `executionCredentialAccess`. Absent on rows written before
   * the field existed, which read as `all`.
   */
  credentialMode?: TriggerCredentialMode
  /**
   * The connector scope the user picked. Only meaningful under
   * `credentialMode: 'selected'`, where runtime access is this scope
   * intersected with the principal's current access.
   */
  executionCredentialAccess?: AgentCredentialAccess
  executionAuthorizationStatus?: TriggerExecutionAuthorizationStatus
  executionAuthorizationCheckedAt?: Date
  executionAuthorizationError?: string
  name: string
  triggerType: TriggerType
  cronExpression?: string
  timeZone?: string
  webhookSecret?: string
  composio?: ComposioTriggerBinding
  /**
   * The existing conversation every fire is delivered into. It must belong to
   * the execution principal in the same team. Required on every new Trigger;
   * absent only on legacy rows created before that.
   */
  targetSessionId?: string
  messageTemplate: string
  enabled: boolean
  source?: TriggerSource
  sourceContext?: TriggerSourceContext
  /** Auto-disable after this time (hourly expiry sweep). */
  expiresAt?: Date
  /** A cron Trigger that switches itself off as its first fire starts, so it runs once. */
  fireOnce?: boolean
  /** Idempotency key for automation callers: create with the same key returns the existing trigger. */
  dedupeKey?: string
  /**
   * Minimum seconds between webhook-triggered runs. A delivery sooner is held
   * (heldDeliveries) and fires with the others when the window ends. Unset or 0: no limit.
   * Cron runs are already rate-bound by their schedule and manual test-fires
   * are user-initiated, so only webhook deliveries consult this.
   */
  minIntervalSeconds?: number
  /** Webhook and Composio only: a delivery that fails these rules is answered and starts no turn. */
  payloadFilters?: PayloadFilter[]
  /**
   * Optimistic fence for execution-affecting edits. Legacy rows without this
   * field are revision 0; new triggers start at revision 1.
   */
  configRevision?: number
  lastRunAt?: Date
  /** Task archive epoch in which this Trigger was created. */
  archiveEpoch?: number
  /** Webhook deliveries that arrived inside the minimum-interval window, oldest first. */
  heldDeliveries?: unknown[]
  /** When a scheduled fire last reached the worker, whatever the turn's outcome. */
  lastFiredAt?: Date
  /** Time of the latest fire that never ran; unset by the next turn that runs. */
  missedRunAt?: Date
  /**
   * Fires in a row whose turn failed for a reason that cannot pass with time.
   * Unset by a turn that runs and by the pause it leads to.
   */
  failedRunCount?: number
  createdAt: Date
  updatedAt: Date
}
