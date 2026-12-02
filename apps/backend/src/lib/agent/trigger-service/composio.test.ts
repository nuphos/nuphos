import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as composioTriggers from '@/lib/composio-triggers'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useModels } from '@/lib/test/doubles/models'

import * as authorization from '../trigger-executor-authorization'

import {
  pauseComposioTriggersForAccount,
  releaseComposioInstance,
  resolveComposioBinding,
} from './composio'

import type { AgentTrigger } from '../trigger-db'

// Composio is never called: the instance calls and the pause are recorded.
const owner = { userId: 'owner', teamId: 'team-1' }
const CREDENTIAL = new ObjectId()
let target: Record<string, unknown> | null = null
let credential: Record<string, unknown> | null = null
let rows: Partial<AgentTrigger>[] = []

useAgentDb({ getConversationBySessionId: async () => target as never })
useModels({
  personalCredentials: () => ({ findOne: async () => credential }),
})
useDb({
  db: () => ({
    collection: () => ({
      find: (filter: Record<string, unknown>) => ({
        toArray: async () =>
          rows.filter((row) => {
            const except = (filter._id as { $ne?: ObjectId } | undefined)?.$ne

            if (except && row._id?.equals(except)) return false
            const instance = filter['composio.triggerInstanceId'] as string | undefined

            if (instance) return row.composio?.triggerInstanceId === instance

            return (
              row.composio?.connectedAccountId ===
              (filter['composio.connectedAccountId'] as string | undefined)
            )
          }),
      }),
    }),
  }),
})

const calls: string[] = []
const spies = [
  spyOn(composioTriggers, 'deleteComposioTrigger').mockImplementation(async (id) => {
    calls.push(`delete ${id}`)
  }),
  spyOn(composioTriggers, 'disableComposioTrigger').mockImplementation(async (id) => {
    calls.push(`disable ${id}`)
  }),
  spyOn(authorization, 'pauseTrigger').mockImplementation(async (trigger) => {
    calls.push(`pause ${String(trigger._id)}`)

    return true
  }),
]
const previous = { ...config.byos.composio }

Object.assign(config.byos.composio, { apiKey: 'key', webhookSecret: 'secret' })
afterAll(() => {
  Object.assign(config.byos.composio, previous)
  for (const spy of spies) spy.mockRestore()
})

beforeEach(() => {
  calls.length = 0
  rows = []
  target = { userId: 'owner', teamId: 'team-1', kind: 'agent', avatar: { emoji: 'x' } }
  credential = { _id: CREDENTIAL, composioAccountId: 'ca_1' }
})

const input = { event: 'gmail.new_message', credentialId: CREDENTIAL.toHexString() }

describe('resolveComposioBinding', () => {
  test('binds the owner credential connection to their own Bot', async () => {
    expect(
      await resolveComposioBinding({ ...input, config: { query: 'is:important' } }, owner, 's'),
    ).toEqual({
      event: 'gmail.new_message',
      credentialId: CREDENTIAL.toHexString(),
      connectedAccountId: 'ca_1',
      config: { query: 'is:important' },
    })
  })

  test('refuses a Task that is not a Bot, or a Bot of someone else', async () => {
    target = { userId: 'owner', teamId: 'team-1', kind: 'agent' }
    await expect(resolveComposioBinding(input, owner, 's')).rejects.toMatchObject({
      code: 'composio_trigger_bot_only',
    })
    target = { userId: 'other', teamId: 'team-1', kind: 'agent', avatar: { emoji: 'x' } }
    await expect(resolveComposioBinding(input, owner, 's')).rejects.toMatchObject({
      code: 'composio_trigger_bot_only',
    })
  })

  test('refuses a credential without a Composio connection and an unknown event', async () => {
    credential = { _id: CREDENTIAL }
    await expect(resolveComposioBinding(input, owner, 's')).rejects.toMatchObject({
      code: 'composio_credential_required',
    })
    await expect(
      resolveComposioBinding({ ...input, event: 'slack.message' }, owner, 's'),
    ).rejects.toMatchObject({ code: 'invalid_composio_event' })
  })

  test('is unavailable until Composio events are set up', async () => {
    Object.assign(config.byos.composio, { webhookSecret: undefined })
    await expect(resolveComposioBinding(input, owner, 's')).rejects.toMatchObject({
      status: 503,
    })
    Object.assign(config.byos.composio, { webhookSecret: 'secret' })
  })
})

function row(enabled: boolean, instance = 'ti_1'): Partial<AgentTrigger> {
  return {
    _id: new ObjectId(),
    enabled,
    triggerType: 'composio',
    composio: {
      event: 'gmail.new_message',
      credentialId: CREDENTIAL.toHexString(),
      connectedAccountId: 'ca_1',
      config: {},
      triggerInstanceId: instance,
    },
  }
}

describe('releaseComposioInstance', () => {
  test('deletes an instance no Trigger holds any more', async () => {
    await releaseComposioInstance('ti_1')
    expect(calls).toEqual(['delete ti_1'])
  })

  test('disables an instance only paused Triggers hold', async () => {
    rows = [row(false)]
    await releaseComposioInstance('ti_1')
    expect(calls).toEqual(['disable ti_1'])
  })

  test('keeps an instance another enabled Trigger still holds', async () => {
    const mine = row(true)

    rows = [mine, row(true)]
    await releaseComposioInstance('ti_1', mine._id)
    expect(calls).toEqual([])
  })
})

test('a disconnected account pauses its enabled Triggers and deletes their instances', async () => {
  const on = row(true)
  const off = row(false, 'ti_2')

  rows = [on, off]
  await pauseComposioTriggersForAccount('ca_1', 'gone')
  expect(calls).toEqual([`pause ${String(on._id)}`, 'delete ti_1', 'delete ti_2'])
})
