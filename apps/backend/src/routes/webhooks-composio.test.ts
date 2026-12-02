import { createHmac } from 'node:crypto'

import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as composioService from '@/lib/agent/trigger-service/composio'
import { errorHandler } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'
import { useModels } from '@/lib/test/doubles/models'

import * as delivery from './webhook-delivery'

import type { AgentTrigger } from '@/lib/agent/trigger-db'

// The one endpoint every Composio event of the project reaches. Nothing is
// fired for real: delivery and the pause on an expired account are recorded.
const SECRET = 'composio-test-secret'
const CREDENTIAL = new ObjectId()
let triggers: AgentTrigger[] = []
let credentialAccount: string | null = 'ca_1'

useDb({
  db: () => ({
    collection: () => ({
      find: (filter: Record<string, unknown>) => ({
        toArray: () =>
          Promise.resolve(
            triggers.filter(
              (t) => t.composio?.triggerInstanceId === filter['composio.triggerInstanceId'],
            ),
          ),
      }),
    }),
  }),
})
useModels({
  personalCredentials: () => ({
    findOne: (filter: { composioAccountId?: string }) =>
      Promise.resolve(
        credentialAccount && filter.composioAccountId === credentialAccount
          ? { _id: CREDENTIAL }
          : null,
      ),
  }),
})

const delivered: { trigger: AgentTrigger; payload: unknown }[] = []
let outcome: delivery.DeliveryOutcome = { kind: 'fired' }
// What a Trigger answers, by its name, ahead of `outcome`; a function throws.
let outcomeByName: Record<string, delivery.DeliveryOutcome | (() => never)> = {}
const deliverSpy = spyOn(delivery, 'deliverToTrigger').mockImplementation((trigger, payload) => {
  delivered.push({ trigger, payload })
  const own = outcomeByName[trigger.name]

  if (typeof own === 'function') return Promise.reject(new Error('delivery failed'))

  return Promise.resolve(own ?? outcome)
})
const paused: string[] = []
const pauseSpy = spyOn(composioService, 'pauseComposioTriggersForAccount').mockImplementation(
  (accountId) => {
    paused.push(accountId)

    return Promise.resolve()
  },
)
const previous = { ...config.byos.composio }

Object.assign(config.byos.composio, { webhookSecret: SECRET })
afterAll(() => {
  Object.assign(config.byos.composio, previous)
  deliverSpy.mockRestore()
  pauseSpy.mockRestore()
})

const { webhooksRoutes } = await import('./webhooks')
const app = new Hono().onError(errorHandler).route('/', webhooksRoutes)

function trigger(overrides: Partial<AgentTrigger> = {}): AgentTrigger {
  return {
    _id: new ObjectId(),
    userId: 'owner',
    teamId: 'team-1',
    name: 'mail',
    triggerType: 'composio',
    messageTemplate: 'New mail {{payload}}',
    enabled: true,
    targetSessionId: 'bot-session',
    composio: {
      event: 'gmail.new_message',
      credentialId: CREDENTIAL.toHexString(),
      connectedAccountId: 'ca_1',
      config: {},
      triggerInstanceId: 'ti_1',
    },
    ...overrides,
  } as AgentTrigger
}

let seq = 0

function mailEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt',
    type: 'composio.trigger.message',
    metadata: {
      trigger_id: 'ti_1',
      trigger_slug: 'GMAIL_NEW_GMAIL_MESSAGE',
      connected_account_id: 'ca_1',
    },
    data: {
      message_id: 'm1',
      thread_id: 't1',
      sender: 'Boss <boss@example.com>',
      subject: 'Private subject',
      message_text: 'Private body',
    },
    ...overrides,
  }
}

async function post(
  event: unknown,
  { id = `msg_${String(++seq)}`, secret = SECRET, timestamp = Math.floor(Date.now() / 1000) } = {},
) {
  const body = JSON.stringify(event)
  const signature = createHmac('sha256', secret)
    .update(`${id}.${String(timestamp)}.${body}`)
    .digest('base64')

  return await app.request('/composio', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': `v1,${signature}`,
    },
    body,
  })
}

beforeEach(() => {
  triggers = [trigger()]
  credentialAccount = 'ca_1'
  delivered.length = 0
  paused.length = 0
  outcome = { kind: 'fired' }
  outcomeByName = {}
})

describe('POST /webhooks/composio', () => {
  test('refuses a wrong or stale signature', async () => {
    expect((await post(mailEvent(), { secret: 'other' })).status).toBe(401)
    expect(
      (await post(mailEvent(), { timestamp: Math.floor(Date.now() / 1000) - 600 })).status,
    ).toBe(401)
    expect(delivered).toHaveLength(0)
  })

  test('hands the Bot only the event and its ids', async () => {
    const res = await post(mailEvent())

    expect(res.status).toBe(200)
    expect(delivered).toHaveLength(1)
    expect(delivered[0]!.payload).toEqual({
      event: 'gmail.new_message',
      message_id: 'm1',
      thread_id: 't1',
    })
  })

  test('ignores a replay of the same delivery', async () => {
    await post(mailEvent(), { id: 'replayed' })
    const res = await post(mailEvent(), { id: 'replayed' })

    expect(await res.json()).toMatchObject({ skipped: true, reason: 'duplicate' })
    expect(delivered).toHaveLength(1)
  })

  test('lets a retry through after the Trigger refused it for now', async () => {
    outcome = { kind: 'retry', retryAfterSeconds: 30, reason: 'cooldown' }
    expect((await post(mailEvent(), { id: 'retried' })).status).toBe(429)
    outcome = { kind: 'fired' }
    expect((await post(mailEvent(), { id: 'retried' })).status).toBe(200)
    expect(delivered).toHaveLength(2)
  })

  test('a retry reaches only the Trigger that refused the delivery', async () => {
    triggers = [trigger({ name: 'took' }), trigger({ name: 'refused' })]
    outcomeByName = { refused: { kind: 'retry', retryAfterSeconds: 30, reason: 'cooldown' } }
    expect((await post(mailEvent(), { id: 'partial' })).status).toBe(429)
    expect(delivered.map((d) => d.trigger.name)).toEqual(['took', 'refused'])

    delivered.length = 0
    outcomeByName = {}
    expect((await post(mailEvent(), { id: 'partial' })).status).toBe(200)
    expect(delivered.map((d) => d.trigger.name)).toEqual(['refused'])
  })

  test('calls a delivery a duplicate only when every Trigger already took it', async () => {
    triggers = [trigger({ name: 'a' }), trigger({ name: 'b' })]
    await post(mailEvent(), { id: 'twice' })
    const res = await post(mailEvent(), { id: 'twice' })

    expect(await res.json()).toMatchObject({ skipped: true, reason: 'duplicate' })
    expect(delivered).toHaveLength(2)
  })

  test('a delivery that threw is let through again', async () => {
    outcomeByName = {
      mail: () => {
        throw new Error('unused')
      },
    }
    expect((await post(mailEvent(), { id: 'threw' })).status).toBeGreaterThanOrEqual(500)
    outcomeByName = {}
    expect((await post(mailEvent(), { id: 'threw' })).status).toBe(200)
    expect(delivered).toHaveLength(2)
  })

  test('drops an event for another connected account', async () => {
    const event = mailEvent()

    event.metadata.connected_account_id = 'ca_other'
    await post(event)
    expect(delivered).toHaveLength(0)
  })

  test('drops an event for another trigger slug', async () => {
    const event = mailEvent()

    event.metadata.trigger_slug = 'GOOGLECALENDAR_EVENT_CANCELED_DELETED_TRIGGER'
    await post(event)
    expect(delivered).toHaveLength(0)
  })

  test('drops an event once the credential no longer holds the account', async () => {
    credentialAccount = 'ca_reconnected'
    await post(mailEvent())
    expect(delivered).toHaveLength(0)
  })

  test('drops an event for a paused Trigger or an unknown instance', async () => {
    triggers = [trigger({ enabled: false })]
    await post(mailEvent())
    const unknown = mailEvent()

    unknown.metadata.trigger_id = 'ti_unknown'
    expect(await (await post(unknown)).json()).toMatchObject({ reason: 'unknown_trigger' })
    expect(delivered).toHaveLength(0)
  })

  test('applies payload filters to the sender without passing it on', async () => {
    triggers = [
      trigger({
        payloadFilters: [{ path: 'sender_email', in: ['someone@else.com'] }],
      }),
    ]
    await post(mailEvent())
    expect(delivered).toHaveLength(0)
  })

  test('delivers to every Trigger sharing one instance', async () => {
    triggers = [trigger(), trigger()]
    expect(await (await post(mailEvent())).json()).toMatchObject({ delivered: 2 })
  })

  test('pauses the Triggers of an expired account', async () => {
    const res = await post({
      id: 'e',
      type: 'composio.connected_account.expired',
      data: { id: 'ca_1' },
    })

    expect(res.status).toBe(200)
    expect(paused).toEqual(['ca_1'])
  })
})
