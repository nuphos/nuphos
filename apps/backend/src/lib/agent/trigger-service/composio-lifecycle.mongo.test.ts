// How email and calendar Triggers share and give back their Composio instance, against a real
// database: Composio itself is stood in for, and records each instance it starts and deletes.
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as composioTriggers from '@/lib/composio-triggers'
import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { personalCredentials } from '@/models'

import { agentConversations } from '../db/shared'
import { agentTriggers } from '../trigger-db'
import { pauseTrigger } from '../trigger-executor-authorization'

import { createTrigger } from './create'
import { deleteTrigger } from './delete'
import { updateTrigger } from './update'

const TEAM = new ObjectId()
const OWNER = new ObjectId()
const CREDENTIAL = new ObjectId()
const teamId = TEAM.toHexString()
const userId = OWNER.toHexString()
const bot = `composio-lifecycle-${teamId}`
const actor = { userId, teamId }

// Composio upserts by event, account and config: the same three give the same instance.
const live = new Set<string>()
let started = 0

const spies = [
  spyOn(composioTriggers, 'upsertComposioTrigger').mockImplementation(async (input) => {
    const id = `ti_${input.event}_${JSON.stringify(input.config)}`

    started++
    live.add(id)

    return id
  }),
  spyOn(composioTriggers, 'deleteComposioTrigger').mockImplementation(async (id) => {
    live.delete(id)
  }),
  spyOn(composioTriggers, 'composioAccountActive').mockImplementation(async () => true),
]
const previous = { ...config.byos.composio }

const create = async (name: string, query = 'from:boss') => {
  const created = await createTrigger(
    {
      name,
      triggerType: 'composio',
      targetSessionId: bot,
      messageTemplate: 'Summarize {{payload}}',
      composio: {
        event: 'gmail.new_message',
        credentialId: CREDENTIAL.toHexString(),
        config: { query },
      },
    },
    { ...actor, source: 'user', credentialMode: 'all' },
  )

  return { id: String(created.id) }
}
const instanceOf = async (id: string) =>
  (await agentTriggers().findOne({ _id: new ObjectId(id) }))?.composio?.triggerInstanceId

describe.skipIf(!process.env.TEST_MONGODB_URI)('a Composio instance’s holders', () => {
  beforeAll(async () => {
    Object.assign(config.byos.composio, { apiKey: 'key', webhookSecret: 'secret' })
    await connectDb()
    const now = new Date()

    await teams().insertOne({
      _id: TEAM,
      name: 'Composio lifecycle',
      ownerID: OWNER,
      createdAt: now,
      members: [{ userId: OWNER, role: 'ADMINISTRATOR', joinedAt: now }],
    } as never)
    await agentConversations().insertOne({
      sessionId: bot,
      teamId,
      userId,
      avatar: '07-ada',
      title: 'Mail Watcher',
      firstMessage: '',
      messageCount: 0,
      createdAt: now,
      lastActiveAt: now,
    } as never)
    await personalCredentials().insertOne({
      _id: CREDENTIAL,
      userId,
      teamId,
      provider: 'gmail',
      providerUserId: 'owner@example.com',
      login: 'owner@example.com',
      composioAccountId: 'ca_owner',
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      createdAt: now,
      updatedAt: now,
    })
  })

  afterAll(async () => {
    Object.assign(config.byos.composio, previous)
    for (const spy of spies) spy.mockRestore()
    await teams().deleteOne({ _id: TEAM })
    await agentConversations().deleteMany({ teamId })
    await personalCredentials().deleteMany({ teamId })
    await agentTriggers().deleteMany({ teamId })
    await closeDb()
  })

  beforeEach(async () => {
    await agentTriggers().deleteMany({ teamId })
    live.clear()
    started = 0
  })

  test('two Triggers share one instance, which lives until the last of them is deleted', async () => {
    const first = await create('First')
    const second = await create('Second')
    const instance = await instanceOf(first.id)

    expect(instance).toBeDefined()
    expect(await instanceOf(second.id)).toBe(instance)
    await deleteTrigger(first.id, actor)
    expect(live.has(instance!)).toBe(true)
    await deleteTrigger(second.id, actor)
    expect(live.size).toBe(0)
  })

  test('pausing gives the instance back, and resuming starts it again', async () => {
    const trigger = await create('Paused')
    const instance = await instanceOf(trigger.id)

    await updateTrigger(trigger.id, actor, { enabled: false })
    expect(live.size).toBe(0)
    expect(await instanceOf(trigger.id)).toBeUndefined()
    await updateTrigger(trigger.id, actor, { enabled: true })
    expect(await instanceOf(trigger.id)).toBe(instance)
    expect(live.has(instance!)).toBe(true)
  })

  test('a paused Trigger does not keep the instance its enabled twin gives back', async () => {
    const on = await create('On')
    const off = await create('Off')

    await updateTrigger(off.id, actor, { enabled: false })
    expect(live.size).toBe(1)
    await deleteTrigger(on.id, actor)
    expect(live.size).toBe(0)
  })

  test('a changed query moves to its own instance and gives the old one back', async () => {
    const trigger = await create('Moved')
    const before = await instanceOf(trigger.id)

    await updateTrigger(trigger.id, actor, { composioConfig: { query: 'from:ceo' } })
    const after = await instanceOf(trigger.id)

    expect(after).not.toBe(before)
    expect([...live]).toEqual([after!])
  })

  test('a Trigger created while its twin is deleted keeps the instance they share', async () => {
    const first = await create('Leaving')

    await Promise.all([deleteTrigger(first.id, actor), create('Arriving')])
    expect(live.size).toBe(1)
    expect(started).toBe(2)
  })

  test('a pause by Nuphos itself gives the instance back too', async () => {
    const trigger = await create('Unauthorized')
    const row = await agentTriggers().findOne({ _id: new ObjectId(trigger.id) })

    expect(await pauseTrigger(row!, 'The owner left the team', new Date())).toBe(true)
    expect(live.size).toBe(0)
  })
})
