import { ObjectId } from 'mongodb'

import {
  composioEventSpec,
  composioTriggersConfigured,
  deleteComposioTrigger,
  disableComposioTrigger,
  isComposioTriggerEvent,
  parseComposioTriggerConfig,
  upsertComposioTrigger,
} from '@/lib/composio-triggers'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { composioUserId } from '@/lib/personal-credentials/composio'
import { personalCredentials } from '@/models'

import { getConversationBySessionId } from '../db'
import { isBot } from '../db/access'
import { agentTriggers } from '../trigger-db'
import { pauseTrigger } from '../trigger-executor-authorization'

import type { ComposioTriggerBinding } from '../trigger-db'

export type ComposioTriggerInput = { event?: unknown; credentialId?: unknown; config?: unknown }

/**
 * The binding a new Composio Trigger gets, checked against everything it may
 * reach: a mailbox or calendar is its owner's private data, so the Personal
 * Credential must be the owner's own Composio connection in this team, and the
 * Trigger may only wake a Bot of theirs, which nobody else can read.
 */
export async function resolveComposioBinding(
  input: unknown,
  owner: { userId: string; teamId?: string },
  targetSessionId: string,
): Promise<ComposioTriggerBinding> {
  if (!composioTriggersConfigured()) {
    throw new AppError(
      503,
      'composio_triggers_unavailable',
      'Email and calendar Triggers are not set up on this Nuphos server',
    )
  }
  const raw = (input && typeof input === 'object' ? input : {}) as ComposioTriggerInput

  if (!isComposioTriggerEvent(raw.event)) {
    throw new AppError(400, 'invalid_composio_event', 'composio.event is not a supported event')
  }
  const { event } = raw
  const target = await getConversationBySessionId(targetSessionId)

  if (!target || !isBot(target) || target.userId !== owner.userId) {
    throw new AppError(
      400,
      'composio_trigger_bot_only',
      'An email or calendar Trigger can only wake a Bot of your own',
    )
  }
  if (typeof raw.credentialId !== 'string' || !ObjectId.isValid(raw.credentialId)) {
    throw new AppError(400, 'invalid_request', 'composio.credentialId is required')
  }
  const { provider } = composioEventSpec(event)
  const credential = owner.teamId
    ? await personalCredentials().findOne({
        _id: new ObjectId(raw.credentialId),
        userId: owner.userId,
        teamId: owner.teamId,
        provider,
      })
    : null

  if (!credential?.composioAccountId) {
    throw new AppError(
      400,
      'composio_credential_required',
      `Connect your ${provider === 'gmail' ? 'Gmail' : 'Google Calendar'} as a Personal Credential first`,
    )
  }

  return {
    event,
    credentialId: credential._id.toHexString(),
    connectedAccountId: credential.composioAccountId,
    config: parseComposioTriggerConfig(event, raw.config),
  }
}

/**
 * The binding again before it is restarted: the credential it was made with
 * must still be its owner's and still hold the same connection, since a
 * reconnect makes a new Composio account the old Trigger never asked for.
 */
export async function assertComposioBindingCurrent(
  binding: ComposioTriggerBinding,
  owner: { userId: string; teamId?: string },
): Promise<void> {
  if (!composioTriggersConfigured()) {
    throw new AppError(
      503,
      'composio_triggers_unavailable',
      'Email and calendar Triggers are not set up on this Nuphos server',
    )
  }
  const credential =
    owner.teamId && ObjectId.isValid(binding.credentialId)
      ? await personalCredentials().findOne({
          _id: new ObjectId(binding.credentialId),
          userId: owner.userId,
          teamId: owner.teamId,
        })
      : null

  if (credential?.composioAccountId !== binding.connectedAccountId) {
    throw new AppError(
      400,
      'composio_credential_required',
      'The account this Trigger watched was disconnected; create a new Trigger after reconnecting it',
    )
  }
}

/** Starts (or restarts) the binding's Composio instance and returns the binding with its id. */
export async function startComposioInstance(
  binding: ComposioTriggerBinding,
  owner: { userId: string; teamId?: string },
): Promise<ComposioTriggerBinding> {
  if (!owner.teamId) {
    throw new AppError(
      400,
      'composio_credential_required',
      'Email and calendar Triggers need a team',
    )
  }
  const triggerInstanceId = await upsertComposioTrigger({
    event: binding.event,
    connectedAccountId: binding.connectedAccountId,
    userId: composioUserId(owner.teamId, owner.userId),
    config: binding.config,
  })

  return { ...binding, triggerInstanceId }
}

/**
 * Composio upserts by event, account and config, so two Triggers with the same
 * three share one instance. Each is released only by the last Trigger holding
 * it: deleted once none holds it, disabled once none that holds it is on.
 */
export async function releaseComposioInstance(
  triggerInstanceId: string | undefined,
  exceptTriggerId?: ObjectId,
): Promise<void> {
  if (!triggerInstanceId) return
  try {
    const holders = await agentTriggers()
      .find(
        {
          'composio.triggerInstanceId': triggerInstanceId,
          ...(exceptTriggerId ? { _id: { $ne: exceptTriggerId } } : {}),
        },
        { projection: { enabled: 1 } },
      )
      .toArray()

    if (holders.length === 0) await deleteComposioTrigger(triggerInstanceId)
    else if (!holders.some((holder) => holder.enabled))
      await disableComposioTrigger(triggerInstanceId)
  } catch (error) {
    // Best effort: an instance left running only sends events the endpoint drops.
    logError('agent.trigger.composio_release_failed', error, {
      trigger_instance_id: triggerInstanceId,
    })
  }
}

/**
 * A connection that is gone or expired can wake nothing again: every Trigger
 * watching it is paused, with the reason shown on it, and its instance deleted.
 * A reconnect makes a new connection, so the owner creates a new Trigger.
 */
export async function pauseComposioTriggersForAccount(
  connectedAccountId: string,
  reason: string,
): Promise<void> {
  const triggers = await agentTriggers()
    .find({ triggerType: 'composio', 'composio.connectedAccountId': connectedAccountId })
    .toArray()
  const instances = new Set<string>()

  for (const trigger of triggers) {
    if (trigger.composio?.triggerInstanceId) instances.add(trigger.composio.triggerInstanceId)
    if (trigger.enabled)
      await pauseTrigger(trigger, reason, new Date()).catch((error: unknown) => {
        logError('agent.trigger.composio_pause_failed', error, {
          trigger_id: trigger._id?.toHexString(),
        })
      })
  }
  for (const id of instances) {
    await deleteComposioTrigger(id).catch((error: unknown) => {
      logError('agent.trigger.composio_release_failed', error, { trigger_instance_id: id })
    })
  }
}
