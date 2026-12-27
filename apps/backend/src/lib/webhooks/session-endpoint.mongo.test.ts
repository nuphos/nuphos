import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { fullAccessFrom } from '@/lib/agent/auto-mode/start-mode'
import { upsertConversationShell } from '@/lib/agent/db/conversations'
import { agentConversations } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { signIn } from '@/lib/test/sign-in'
import { startChoice } from '@/routes/mcp/ask-pick'

import { queueWebhookEvents, teamWebhooks, webhookDeliveries } from './store'

const teamId = randomUUID()
const userId = randomUUID()
const hook = async (enabled = true, team = teamId) => {
  const _id = new ObjectId()

  await teamWebhooks().insertOne({
    _id,
    teamId: team,
    name: 'endpoint',
    url: 'https://example.com/hook',
    events: ['session.turn.completed'],
    headers: [],
    enabled,
    createdBy: userId,
    createdAt: new Date(),
    updatedAt: new Date(),
  })

  return _id.toHexString()
}
const me = signIn(userId)
const start = (webhook_id: string) => startChoice({ webhook_id }, null, teamId, me)
const session = async (webhookId?: string, parentSessionId?: string) => {
  const sessionId = randomUUID()

  await upsertConversationShell({
    sessionId,
    userId,
    teamId,
    title: '',
    firstMessage: 'hi',
    locale: 'en',
    agentRuntime: 'claude-code',
    ...(webhookId ? { webhookId } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
  })

  return sessionId
}
const queued = async (sessionId: string, tries = 100) => {
  queueWebhookEvents(sessionId)
  for (let i = 0; i < tries; i++) {
    const rows = await webhookDeliveries()
      .find({ sessionId, hint: { $ne: 'session.started' } })
      .toArray()

    if (rows.length)
      return rows.map((row) => row.webhookId.toHexString()).sort((x, y) => x.localeCompare(y))
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  return []
}

// #4747: a session an endpoint started reports to that endpoint, not the whole team.
describe.skipIf(!process.env.TEST_MONGODB_URI)('a session started for one webhook', () => {
  let a = ''

  beforeAll(async () => {
    await connectDb()
    a = await hook()
    await hook()
  })
  afterAll(async () => {
    await teamWebhooks().deleteMany({ createdBy: userId })
    await webhookDeliveries().deleteMany({ teamId })
    await agentConversations().deleteMany({ userId })
    await closeDb()
  })

  test('nuphos_ask takes only an enabled webhook of the same team, for a new session', async () => {
    expect(await start(a)).toEqual({ mode: fullAccessFrom(me), webhookId: a })
    for (const id of [
      'not-an-id',
      new ObjectId().toHexString(),
      await hook(false),
      await hook(true, randomUUID()),
    ])
      expect(await start(id)).toHaveProperty('refused')

    expect(await startChoice({ webhook_id: a }, {} as never, teamId, me)).toEqual({
      refused: 'webhook_id applies to a new session only.',
    })
  })

  test('its events are queued for that endpoint alone, and its Tasks report there too', async () => {
    const own = await session(a)
    const task = await session(undefined, own)

    expect((await agentConversations().findOne({ sessionId: own }))?.webhookId).toBe(a)
    expect(await queued(own)).toEqual([a])
    expect(await queued(task)).toEqual([a])
    expect(await queued(await session(undefined, task))).toEqual([a])
  })

  // #4972: a Bot nested under another conversation is never part of its subtree.
  test('a Bot under that session, and its Tasks, report only to a webhook the Bot was started with', async () => {
    const own = await session(a)
    const bot = await session(undefined, own)
    const botWithHook = await session(a, own)

    await agentConversations().updateMany(
      { sessionId: { $in: [bot, botWithHook] } },
      { $set: { avatar: '07-ada' } },
    )

    expect(await queued(bot, 30)).toEqual([])
    expect(await queued(await session(undefined, bot), 30)).toEqual([])
    expect(await queued(botWithHook)).toEqual([a])
    expect(await queued(await session(undefined, own))).toEqual([a])
  })

  // #7733: the session started for an endpoint announces its start there, once, and no other does.
  test('only a session created with a webhook announces its start', async () => {
    // Queued in the background, so give it time before reading none.
    const started = async (sessionId: string) => {
      await new Promise((resolve) => setTimeout(resolve, 300))

      return webhookDeliveries().find({ sessionId, hint: 'session.started' }).toArray()
    }
    const own = await session(a)
    const rows = await started(own)

    expect(rows.map((row) => row.webhookId.toHexString())).toEqual([a])
    expect(await started(await session(undefined, own))).toEqual([])
    expect(await started(await session())).toEqual([])
  })

  // #4928: no team-wide fan-out; a session nobody started for an endpoint reports nowhere.
  test('a session started without a webhook sends no events', async () => {
    expect(await queued(await session(), 30)).toEqual([])
    expect(await queued(await session(undefined, await session()), 30)).toEqual([])
  })
})
