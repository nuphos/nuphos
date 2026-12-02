import { fireTrigger } from '@/lib/agent/trigger-executor'
import { TRIGGER_PAUSED } from '@/lib/agent/trigger-executor-authorization'
import { claimWindow } from '@/lib/agent/trigger-held-claim'
import { holdDelivery } from '@/lib/agent/trigger-held-deliveries'
import { AppError } from '@/lib/errors'
import { logError, logEvent } from '@/lib/observability'

import type { AgentTrigger } from '@/lib/agent/trigger-db'
import type { Context } from 'hono'

const QUEUE_RETRY_SECONDS = 30

/** A run an account event (email, calendar) started reads as one, not as a webhook. */
export const deliveryRunKind = (trigger: AgentTrigger) =>
  trigger.triggerType === 'composio' ? ('event' as const) : ('webhook' as const)

export type DeliveryOutcome =
  | { kind: 'fired' }
  | { kind: 'held'; firesInSeconds: number }
  | { kind: 'paused'; reason: string }
  | { kind: 'retry'; reason: string; retryAfterSeconds: number }

/**
 * A delivery is accepted or refused, never acknowledged and dropped. Deliveries close together
 * need no guard: a busy conversation parks them and runs them together in its next turn. A
 * Trigger set to fire at most every minIntervalSeconds holds what arrives inside the window
 * and fires it all once the window ends, because senders such as GitHub never retry a 429.
 */
export async function deliverToTrigger(
  trigger: AgentTrigger,
  payload: unknown,
): Promise<DeliveryOutcome> {
  const triggerId = String(trigger._id)
  let fired = payload

  if ((trigger.minIntervalSeconds ?? 0) > 0) {
    const claim = await claimWindow(trigger, payload)

    if ('waitSeconds' in claim) {
      if (!(await holdDelivery(trigger, payload, claim.waitSeconds))) {
        return { kind: 'retry', reason: 'rate_limited', retryAfterSeconds: claim.waitSeconds }
      }
      logEvent('info', 'webhook.held', { trigger_id: triggerId, fires_in: claim.waitSeconds })

      return { kind: 'held', firesInSeconds: claim.waitSeconds }
    }
    fired = claim.payload
  }
  try {
    const { run } = await fireTrigger(trigger, fired, { runKind: deliveryRunKind(trigger) })

    // Accepted: the turn runs in the background, after the sender has its answer.
    void run.catch((err: unknown) => {
      logError('webhook.trigger_execution_failed', err, { trigger_id: triggerId })
    })
  } catch (error) {
    logError('webhook.trigger_execution_failed', error, { trigger_id: triggerId })
    // The conversation's queue is unavailable: the sender retries, so nothing is lost.
    if (error instanceof AppError && error.status === 429)
      return { kind: 'retry', reason: error.code, retryAfterSeconds: QUEUE_RETRY_SECONDS }
    // The Trigger was just paused for a reason its owner is told; like a disabled one, a sender
    // retrying would not help, and a 4xx can make it turn the webhook off.
    if (error instanceof AppError && TRIGGER_PAUSED.has(error.code))
      return { kind: 'paused', reason: error.code }
    throw error
  }

  return { kind: 'fired' }
}

/** The answer a sender gets for one delivery. */
export function deliveryResponse(c: Context, outcome: DeliveryOutcome) {
  switch (outcome.kind) {
    case 'fired':
      return c.json({ ok: true })
    case 'held':
      return c.json({ ok: true, held: true, firesInSeconds: outcome.firesInSeconds }, 202)
    case 'paused':
      return c.json({ ok: false, reason: outcome.reason }, 200)
    case 'retry':
      return refuse(c, outcome.retryAfterSeconds, outcome.reason)
  }
}

export function refuse(c: Context, retryAfterSeconds: number, reason: string) {
  c.header('Retry-After', String(retryAfterSeconds))

  return c.json({ ok: false, reason, retryAfterSeconds }, 429)
}
