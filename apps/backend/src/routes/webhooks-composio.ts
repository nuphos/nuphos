import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { agentTriggers } from '@/lib/agent/trigger-db'
import { matchesPayloadFilters } from '@/lib/agent/trigger-payload-filter'
import { pauseComposioTriggersForAccount } from '@/lib/agent/trigger-service/composio'
import {
  composioEventPayload,
  composioEventSpec,
  composioFilterView,
  verifyComposioSignature,
} from '@/lib/composio-triggers'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'
import { claimRun, getRedis, redisEnabled } from '@/lib/redis'
import { personalCredentials } from '@/models'
import { deliverToTrigger, deliveryResponse, refuse } from '@/routes/webhook-delivery'

import type { AgentTrigger } from '@/lib/agent/trigger-db'
import type { DeliveryOutcome } from '@/routes/webhook-delivery'

// Every Composio event of the project arrives here, signed with the webhook
// subscription's secret, and is routed by the trigger instance id Nuphos stored
// on the Trigger that asked for it. Mail and calendars are their owner's
// private data: nothing of an event's content is logged or handed on, only the
// ids a Bot reads it by, with its owner's own credential.
export const composioWebhookRoutes = new Hono()

const MAX_BODY_BYTES = 1024 * 1024
// Longer than the signature tolerance, so a replay is refused for as long as
// its signature would still pass.
const REPLAY_WINDOW_MS = 10 * 60 * 1000

const seen = new Map<string, number>()

/** Claims a delivery id once; without Redis, in this process only. */
async function claimDelivery(webhookId: string): Promise<boolean> {
  const key = `composio:webhook:${webhookId}`

  if (redisEnabled()) return claimRun(key, REPLAY_WINDOW_MS)
  const now = Date.now()

  for (const [id, at] of seen) if (now - at > REPLAY_WINDOW_MS) seen.delete(id)
  if (seen.has(key)) return false
  seen.set(key, now)

  return true
}

/** Lets Composio's retry of a delivery we refused through. */
async function releaseDelivery(webhookId: string): Promise<void> {
  const key = `composio:webhook:${webhookId}`

  if (redisEnabled()) await getRedis().del(key)
  else seen.delete(key)
}

type Envelope = {
  type?: unknown
  metadata?: {
    trigger_id?: unknown
    trigger_slug?: unknown
    connected_account_id?: unknown
  }
  data?: unknown
}

const str = (value: unknown) => (typeof value === 'string' ? value : '')

composioWebhookRoutes.post('/', async (c) => {
  const secret = config.byos.composio.webhookSecret

  if (!secret) {
    throw new AppError(503, 'composio_webhooks_unavailable', 'Composio events are not set up')
  }
  const declared = Number(c.req.header('content-length') ?? 0)

  if (declared > MAX_BODY_BYTES) throw new AppError(413, 'payload_too_large', 'Body too large')
  const body = await c.req.text()

  if (body.length > MAX_BODY_BYTES) throw new AppError(413, 'payload_too_large', 'Body too large')
  const webhookId = c.req.header('webhook-id') ?? ''
  const verdict = verifyComposioSignature({
    secret,
    id: webhookId,
    timestamp: c.req.header('webhook-timestamp') ?? '',
    signature: c.req.header('webhook-signature') ?? '',
    body,
  })

  if (verdict !== 'ok') {
    logEvent('warn', 'composio_webhook.rejected', { reason: verdict })
    throw new AppError(401, 'invalid_signature', 'Webhook signature missing, incorrect or stale')
  }
  if (!(await claimDelivery(webhookId))) {
    return c.json({ ok: true, skipped: true, reason: 'duplicate' }, 200)
  }
  let envelope: Envelope

  try {
    envelope = JSON.parse(body) as Envelope
  } catch {
    return c.json({ ok: true, skipped: true, reason: 'invalid_json' }, 200)
  }
  if (envelope.type === 'composio.connected_account.expired') {
    const accountId = str((envelope.data as { id?: unknown } | undefined)?.id)

    if (accountId)
      await pauseComposioTriggersForAccount(
        accountId,
        'The account this Trigger watched needs to be reconnected. The Trigger was paused.',
      )

    return c.json({ ok: true })
  }
  if (envelope.type !== 'composio.trigger.message') {
    return c.json({ ok: true, skipped: true, reason: 'unsupported_event' }, 200)
  }
  const instanceId = str(envelope.metadata?.trigger_id)
  const accountId = str(envelope.metadata?.connected_account_id)
  const slug = str(envelope.metadata?.trigger_slug)
  const triggers = instanceId
    ? await agentTriggers()
        .find({ triggerType: 'composio', 'composio.triggerInstanceId': instanceId })
        .toArray()
    : []

  if (triggers.length === 0) {
    logEvent('info', 'composio_webhook.unrouted', { trigger_instance_id: instanceId })

    return c.json({ ok: true, skipped: true, reason: 'unknown_trigger' }, 200)
  }
  const outcomes: DeliveryOutcome[] = []

  try {
    for (const trigger of triggers) {
      const outcome = await deliverEvent(trigger, { accountId, slug, data: envelope.data })

      if (outcome) outcomes.push(outcome)
    }
  } catch (error) {
    // A 5xx is retried by Composio; the retry must not read as a replay.
    if (outcomes.length === 0) await releaseDelivery(webhookId)
    throw error
  }
  // Composio retries what was refused, and nothing was fired twice: only when every Trigger it
  // reached refused it for now. Otherwise those that took it keep it.
  if (outcomes.length > 0 && outcomes.every((outcome) => outcome.kind === 'retry')) {
    await releaseDelivery(webhookId)
    const wait = Math.min(...outcomes.map((o) => (o.kind === 'retry' ? o.retryAfterSeconds : 0)))

    return refuse(c, wait, outcomes[0]!.kind === 'retry' ? outcomes[0]!.reason : 'retry')
  }

  return outcomes.length === 1
    ? deliveryResponse(c, outcomes[0]!)
    : c.json({ ok: true, delivered: outcomes.length })
})

/**
 * Hands one event to one Trigger, or drops it: an event for another account than the one
 * the Trigger's owner connected, or than their Personal Credential still holds, is never
 * delivered, so a misrouted event cannot reach someone else's Bot.
 */
async function deliverEvent(
  trigger: AgentTrigger,
  event: { accountId: string; slug: string; data: unknown },
): Promise<DeliveryOutcome | null> {
  const binding = trigger.composio
  const triggerId = String(trigger._id)

  if (!binding) return null
  if (!event.accountId || event.accountId !== binding.connectedAccountId) {
    logEvent('warn', 'composio_webhook.account_mismatch', { trigger_id: triggerId })

    return null
  }
  if (event.slug && event.slug.toUpperCase() !== composioEventSpec(binding.event).slug) {
    logEvent('warn', 'composio_webhook.event_mismatch', { trigger_id: triggerId })

    return null
  }
  if (!trigger.enabled) return null
  const credential =
    trigger.teamId && ObjectId.isValid(binding.credentialId)
      ? await personalCredentials().findOne(
          {
            _id: new ObjectId(binding.credentialId),
            userId: trigger.userId,
            teamId: trigger.teamId,
            composioAccountId: binding.connectedAccountId,
          },
          { projection: { _id: 1 } },
        )
      : null

  if (!credential) {
    logEvent('warn', 'composio_webhook.credential_gone', { trigger_id: triggerId })

    return null
  }
  if (!matchesPayloadFilters(composioFilterView(binding.event, event.data), trigger.payloadFilters))
    return null

  return deliverToTrigger(trigger, composioEventPayload(binding.event, event.data))
}
