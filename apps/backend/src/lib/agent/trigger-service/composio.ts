import { ObjectId } from 'mongodb'

import {
  composioAccountActive,
  composioEventSpec,
  composioTriggersConfigured,
  deleteComposioTrigger,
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

import { withComposioInstanceLock } from './composio-instance'

import type { ComposioTriggerBinding } from '../trigger-db'

type ComposioEventSpec = ReturnType<typeof composioEventSpec>

type ComposioTriggerInput = { event?: unknown; credentialId?: unknown; config?: unknown }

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
  if (
    raw.credentialId !== undefined &&
    (typeof raw.credentialId !== 'string' || !ObjectId.isValid(raw.credentialId))
  ) {
    throw new AppError(400, 'invalid_request', 'composio.credentialId is not a credential id')
  }
  const { provider } = composioEventSpec(event)
  const credential = owner.teamId
    ? await ownerCredential(owner.userId, owner.teamId, provider, raw.credentialId)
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
 * The owner's credential the Trigger watches: the one named, or else their only Composio
 * connection of the provider in the team, so a Bot or a template need not know its id. With
 * several connected accounts nobody can guess which one was meant, so the id is required.
 */
async function ownerCredential(
  userId: string,
  teamId: string,
  provider: ComposioEventSpec['provider'],
  credentialId: string | undefined,
) {
  if (credentialId)
    return personalCredentials().findOne({
      _id: new ObjectId(credentialId),
      userId,
      teamId,
      provider,
    })
  const connected = await personalCredentials()
    .find({ userId, teamId, provider, composioAccountId: { $exists: true } })
    .limit(2)
    .toArray()

  if (connected.length > 1)
    throw new AppError(
      400,
      'composio_credential_ambiguous',
      'Several accounts are connected; name the one to watch in composio.credentialId',
    )

  return connected[0] ?? null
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
  // Expiry leaves the credential holding the same account until its owner reconnects it.
  if (!(await composioAccountActive(binding.connectedAccountId))) {
    throw new AppError(
      400,
      'composio_credential_required',
      'The account this Trigger watches needs to be reconnected before the Trigger can run again',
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
  const instances = new Map<string, ComposioTriggerBinding>()

  for (const trigger of triggers) {
    const binding = trigger.composio

    if (binding?.triggerInstanceId) instances.set(binding.triggerInstanceId, binding)
    if (trigger.enabled)
      await pauseTrigger(trigger, reason, new Date()).catch((error: unknown) => {
        logError('agent.trigger.composio_pause_failed', error, {
          trigger_id: trigger._id?.toHexString(),
        })
      })
  }
  for (const [id, binding] of instances) {
    await withComposioInstanceLock(binding, () => deleteComposioTrigger(id)).catch(
      (error: unknown) => {
        logError('agent.trigger.composio_release_failed', error, { trigger_instance_id: id })
      },
    )
  }
}
