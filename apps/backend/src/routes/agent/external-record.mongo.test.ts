import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'

import { countUnreadConversations } from '@/lib/agent/db/read-state'
import { agentConversations } from '@/lib/agent/db/shared'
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

  test("stays open to a Bot's own token, and ordinary records to their owner", async () => {
    expect(
      (await call(external, 'GET', '/channel-messages', undefined, { 'x-bot': '1' })).status,
    ).not.toBe(404)
    expect((await call(ordinary, 'PATCH', '/title', { title: 'after' })).status).toBe(200)
  })
})
