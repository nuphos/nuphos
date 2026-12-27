import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { renameConversation, setConversationParent } from '@/lib/agent/db/maintenance'
import { countUnreadConversations } from '@/lib/agent/db/read-state'
import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { createReminder } from '@/lib/agent/reminders'
import { setAgentThreadArchived } from '@/lib/agent/thread-bridge'
import { agentTriggers } from '@/lib/agent/trigger-db'
import { fireTrigger } from '@/lib/agent/trigger-executor'
import { resolveExecutionAuthorization } from '@/lib/agent/trigger-executor-authorization'
import { assertBindableSession } from '@/lib/agent/trigger-service/shared'
import { closeDb, connectDb } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useIdentity } from '@/lib/test/doubles/identity'

const userId = randomUUID()
const teamId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const external = randomUUID()
const ordinary = randomUUID()

useAuthMiddleware({
  requireAuth: async (c, next) => {
    c.set('userId', userId)
    if (c.req.header('x-bot')) c.set('cliToken', { botSessionId: 'bot' } as never)
    await next()
  },
})
useIdentity({ getTeamMembership: (async () => ({ role: 'ADMINISTRATOR' })) as never })

const { agent } = await import('@/routes/agent')
const { nuphosAsk } = await import('@/routes/mcp/ask')
const { nuphosUpdateCredentials } = await import('@/routes/mcp/credentials')
const { nuphosUpdateSession } = await import('@/routes/mcp/sessions')
const tool = { userId, principal: { person: true } } as never
const app = new Hono()

app.route('/', agent)
app.onError((error, c) =>
  error instanceof AppError
    ? c.json({ code: error.code }, error.status)
    : c.json({ code: 'unexpected' }, 500),
)

const call = (sessionId: string, method: string, path: string, body?: object, headers = {}) =>
  app.request(`/conversations/${sessionId}${path}?teamId=${teamId}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body ? { body: JSON.stringify({ ...body, teamId }) } : {}),
  })
const stored = () =>
  agentConversations().findOne({ sessionId: external }, { projection: { _id: 0 } })

describe.skipIf(!process.env.TEST_MONGODB_URI)('a record kept for an outside chat', () => {
  beforeAll(async () => {
    await connectDb()
    const record = {
      userId,
      teamId,
      title: 'before',
      firstMessage: '',
      messageCount: 0,
      agentSessionIds: [],
      activitySeq: 3,
      watcherIds: [userId],
      createdAt: new Date(),
      lastActiveAt: new Date(),
    }

    await agentConversations().insertOne({
      ...record,
      sessionId: external,
      kind: 'channel',
      external: 'slack',
      generalAccess: 'none',
    } as never)
    await agentConversations().insertOne({ ...record, sessionId: ordinary } as never)
  })

  afterAll(async () => {
    await agentConversations().deleteMany({ userId })
    await closeDb()
  })

  test('stays out of the unread count', async () => {
    // Runs first, while both records are unread: only the ordinary one counts.
    expect(await countUnreadConversations(userId, teamId)).toBe(1)
  })

  test.each([
    ['GET', '', undefined],
    ['POST', '/read', { seq: 3 }],
    ['PATCH', '/title', { title: 'after' }],
    ['DELETE', '/parent', undefined],
    ['PATCH', '/access', { generalAccess: 'reply' }],
    ['PATCH', '/credentials', { credentialAccess: {} }],
    ['PATCH', '/model-config', { configId: 'model', value: 'a' }],
    ['PUT', '/transcript', { messages: [] }],
    ['DELETE', '/agents/bot', undefined],
  ])('answers %s %s as not found', async (method, path, body) => {
    const before = await stored()

    expect((await call(external, method, path, body)).status).toBe(404)
    expect(await stored()).toEqual(before)
  })

  test('answers the permission mode routes as not found', async () => {
    const read = await app.request(`/auto-mode/bypass?sessionId=${external}`)
    const write = await app.request('/auto-mode/bypass', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: external, bypass: true }),
    })

    expect([read.status, write.status]).toEqual([404, 404])
  })

  test.each([
    [
      'nuphos_update_session',
      () => nuphosUpdateSession({ session_id: external, full_access: true }, tool),
    ],
    [
      'nuphos_update_credentials',
      () => nuphosUpdateCredentials({ session_id: external, team_id: teamId }, tool),
    ],
    ['nuphos_ask', () => nuphosAsk({ session_id: external, team_id: teamId, prompt: 'hi' }, tool)],
  ])('applies the same rule to tool call %#', async (_name, run) => {
    const before = await stored()
    const result = await run()

    expect(JSON.stringify(result)).toContain(`Session not found: ${external}`)
    expect(await stored()).toEqual(before)
  })

  const actor = { userId, teamId, sessionId: ordinary, locale: 'en-US' }
  const dueAt = () => new Date(Date.now() + 3_600_000).toISOString()

  test.each([
    ['a Trigger', () => assertBindableSession(external, teamId, userId)],
    [
      'a reminder',
      () => createReminder({ userId, sessionId: external, text: 'x', dueAt: dueAt() }),
    ],
    ['a new name', async () => assert(await renameConversation(external, userId, teamId, 'after'))],
    [
      'a parent change',
      async () => assert((await setConversationParent(external, userId, teamId, null)) === 'ok'),
    ],
    ['archiving', () => setAgentThreadArchived(actor, external, true)],
  ])('applies the same rule to operation %#', async (_name, run) => {
    const before = await stored()

    await expect(run()).rejects.toThrow()
    expect(await stored()).toEqual(before)
  })

  test('applies the same rule to a row stored earlier', async () => {
    const row = {
      _id: new ObjectId(),
      teamId,
      userId,
      name: 'n',
      triggerType: 'webhook',
      enabled: true,
    }
    const before = await stored()

    await agentTriggers().insertOne({ ...row, targetSessionId: external } as never)
    const earlier = (await agentTriggers().findOne({ _id: row._id }))!

    await expect(fireTrigger(earlier, {}, { runKind: 'manual' } as never)).rejects.toMatchObject({
      status: 409,
      code: 'trigger_target_session_invalid',
    })
    expect((await agentTriggers().findOne({ _id: row._id }))?.enabled).toBe(false)
    expect(await agentMessages().countDocuments({ sessionId: external })).toBe(0)
    expect(await stored()).toEqual(before)
    await expect(
      resolveExecutionAuthorization({ ...earlier, targetSessionId: ordinary }),
    ).resolves.toBeDefined()
    await agentTriggers().deleteOne({ _id: row._id })
  })

  test("stays open to a Bot's own token, and ordinary records to their owner", async () => {
    expect(
      (await call(external, 'GET', '/channel-messages', undefined, { 'x-bot': '1' })).status,
    ).not.toBe(404)
    expect((await call(ordinary, 'PATCH', '/title', { title: 'after' })).status).toBe(200)
  })
})
