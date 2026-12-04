import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as composioTriggers from '@/lib/composio-triggers'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useModels } from '@/lib/test/doubles/models'

import * as authorization from '../trigger-executor-authorization'

import {
  assertComposioBindingCurrent,
  pauseComposioTriggersForAccount,
  resolveComposioBinding,
} from './composio'
import { releaseComposioInstance, withComposioInstanceLock } from './composio-instance'

import type { AgentTrigger } from '../trigger-db'

// Composio is never called: the instance calls and the pause are recorded.
const owner = { userId: 'owner', teamId: 'team-1' }
const CREDENTIAL = new ObjectId()
let target: Record<string, unknown> | null = null
let credential: Record<string, unknown> | null = null
// What a lookup without an id finds: every Composio connection of the owner for the provider.
let connected: Record<string, unknown>[] = []
// Every credential lookup's filter, so a test can check it never reaches past the owner.
let lookups: Record<string, unknown>[] = []
let rows: Partial<AgentTrigger>[] = []
let active = true

useAgentDb({ getConversationBySessionId: async () => target as never })
useModels({
  personalCredentials: () => ({
    findOne: async (filter: Record<string, unknown>) => {
      lookups.push(filter)

      return credential
    },
    find: (filter: Record<string, unknown>) => {
      lookups.push(filter)

      return { limit: () => ({ toArray: async () => connected }) }
    },
  }),
})
const matches = (filter: Record<string, unknown>) =>
  rows.filter((row) => {
    const except = (filter._id as { $ne?: ObjectId } | undefined)?.$ne

    if (except && row._id?.equals(except)) return false
    if ('enabled' in filter && row.enabled !== filter.enabled) return false
    const instance = filter['composio.triggerInstanceId'] as string | undefined

    if (instance) return row.composio?.triggerInstanceId === instance

    return (
      row.composio?.connectedAccountId ===
      (filter['composio.connectedAccountId'] as string | undefined)
    )
  })

useDb({
  db: () => ({
    collection: () => ({
      find: (filter: Record<string, unknown>) => ({ toArray: async () => matches(filter) }),
      findOne: async (filter: Record<string, unknown>) => matches(filter)[0] ?? null,
    }),
  }),
})

const calls: string[] = []
const spies = [
  spyOn(composioTriggers, 'deleteComposioTrigger').mockImplementation(async (id) => {
    calls.push(`delete ${id}`)
  }),
  spyOn(composioTriggers, 'composioAccountActive').mockImplementation(async (id) => {
    calls.push(`status ${id}`)

    return active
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
  active = true
  target = { userId: 'owner', teamId: 'team-1', kind: 'agent', avatar: { emoji: 'x' } }
  credential = { _id: CREDENTIAL, composioAccountId: 'ca_1' }
  connected = [credential]
  lookups = []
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

  test('without a credential id, watches the owner’s only connected account', async () => {
    const { credentialId: _, ...unnamed } = input

    expect(await resolveComposioBinding(unnamed, owner, 's')).toMatchObject({
      credentialId: CREDENTIAL.toHexString(),
      connectedAccountId: 'ca_1',
    })
    connected = []
    await expect(resolveComposioBinding(unnamed, owner, 's')).rejects.toMatchObject({
      code: 'composio_credential_required',
    })
    connected = [credential!, { _id: new ObjectId(), composioAccountId: 'ca_2' }]
    await expect(resolveComposioBinding(unnamed, owner, 's')).rejects.toMatchObject({
      code: 'composio_credential_ambiguous',
    })
    await expect(
      resolveComposioBinding({ ...unnamed, credentialId: 'nope' }, owner, 's'),
    ).rejects.toMatchObject({ code: 'invalid_request' })
  })

  test('looks only at the owner’s own credentials in this team', async () => {
    const { credentialId: _, ...unnamed } = input

    await resolveComposioBinding(unnamed, owner, 's')
    await resolveComposioBinding(input, owner, 's')

    expect(lookups).toEqual([
      {
        userId: 'owner',
        teamId: 'team-1',
        provider: 'gmail',
        composioAccountId: { $exists: true },
      },
      { _id: CREDENTIAL, userId: 'owner', teamId: 'team-1', provider: 'gmail' },
    ])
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

const binding = (instance = 'ti_1') => row(true, instance).composio!

describe('releaseComposioInstance', () => {
  test('deletes an instance no Trigger holds any more', async () => {
    await releaseComposioInstance(binding())
    expect(calls).toEqual(['delete ti_1'])
  })

  test('deletes an instance only paused Triggers hold: resuming one starts it again', async () => {
    rows = [row(false)]
    await releaseComposioInstance(binding())
    expect(calls).toEqual(['delete ti_1'])
  })

  test('keeps an instance another enabled Trigger still holds', async () => {
    const mine = row(true)

    rows = [mine, row(true)]
    await releaseComposioInstance(mine.composio, mine._id)
    expect(calls).toEqual([])
  })

  test('waits for a create holding the same instance, and then sees its row', async () => {
    let stored!: () => void
    const creating = withComposioInstanceLock(binding(), async () => {
      calls.push('upsert ti_1')
      await new Promise<void>((resolve) => {
        stored = resolve
      })
      rows = [row(true)]
      calls.push('stored')
    })
    const release = releaseComposioInstance(binding())

    // The release has queued behind the create, which has started but not stored its row.
    while (!calls.includes('upsert ti_1')) await new Promise((resolve) => setTimeout(resolve, 0))
    stored()
    await Promise.all([creating, release])
    expect(calls).toEqual(['upsert ti_1', 'stored'])
  })
})

describe('assertComposioBindingCurrent', () => {
  test('passes a binding whose connection is still the credential’s and active', async () => {
    await assertComposioBindingCurrent(binding(), owner)
    expect(calls).toEqual(['status ca_1'])
  })

  test('refuses an expired connection until its owner reconnects it', async () => {
    active = false
    await expect(assertComposioBindingCurrent(binding(), owner)).rejects.toMatchObject({
      code: 'composio_credential_required',
    })
  })

  test('refuses a credential that now holds another connection', async () => {
    credential = { _id: CREDENTIAL, composioAccountId: 'ca_2' }
    await expect(assertComposioBindingCurrent(binding(), owner)).rejects.toMatchObject({
      code: 'composio_credential_required',
    })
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
