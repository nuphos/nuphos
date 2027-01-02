// A team and a conversation saved while Nuphos still had the Zeabur connector keep that
// data. The other connectors, and clients released before the removal, must carry on.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import type { AuthVariables } from '@/middleware/auth'

// Seals the Linode token the team holds, as in mfa.test.ts.
process.env.LINODE_BYOK_ENCRYPTION_KEY ??= 'a'.repeat(64)

const { agentConversations } = await import('@/lib/agent/db/shared')
const { upsertConversationShell } = await import('@/lib/agent/db/conversations')
const { closeDb, connectDb } = await import('@/lib/db')
const { mintCliToken } = await import('@/lib/identity/cli-tokens')
const { teams, users } = await import('@/lib/identity/shared')
const { errorHandler } = await import('@/lib/errors')
const { agent } = await import('@/routes/agent')
const { teamsRoutes } = await import('@/routes/teams')
const { teamByosBindings } = await import('@/models')

// Only these routers, not the whole app: every *.mongo.test.ts shares one process, and loading
// an unrelated router here would fix its real auth middleware before that suite replaces it.
const app = new Hono<{ Variables: AuthVariables }>()

app.route('/teams', teamsRoutes)
app.route('/agent', agent)
app.onError(errorHandler)

const userId = new ObjectId()
const teamId = new ObjectId()
const linodeId = new ObjectId()
const sessionId = randomUUID()
const stored = [{ connectionId: new ObjectId(), identities: [{ zeaburId: 'z-1' }] }]
let token = ''

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  return { status: res.status, body: (await res.json().catch(() => null)) as never }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('data of a removed connector', () => {
  beforeAll(async () => {
    await connectDb()
    await users().insertOne({
      _id: userId,
      email: `removed-${userId.toHexString()}@example.com`,
      name: 'Ada',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never)
    await teams().insertOne({
      _id: teamId,
      name: 'Acme',
      createdAt: new Date(),
      updatedAt: new Date(),
      ownerID: userId,
      members: [{ userId, role: 'ADMIN' }],
    } as never)
    await teamByosBindings().insertOne({
      _id: teamId,
      linodeAccounts: [{ id: linodeId, label: 'linode' }],
      zeaburProviders: stored,
    } as never)
    await upsertConversationShell({
      sessionId,
      userId: userId.toHexString(),
      teamId: teamId.toHexString(),
      firstMessage: 'hello',
      agentRuntime: 'claude-code',
    } as never)
    await agentConversations().updateOne(
      { sessionId },
      { $set: { 'credentialAccess.zeaburIds': ['z-1'] } },
    )
    token = (await mintCliToken({ kind: 'personal', userId: userId.toHexString(), name: 'old' }))
      .token
  })
  afterAll(async () => {
    await closeDb()
  })

  test('the removed routes answer 404', async () => {
    const base = `/teams/${teamId.toHexString()}/zeabur-providers`

    expect((await call('GET', base)).status).toBe(404)
    expect((await call('GET', `${base}/z-1/projects`)).status).toBe(404)
    expect((await call('POST', base, { token: 'x' })).status).toBe(404)
  })

  test('credential options and connectors still list the other connections', async () => {
    const options = await call('GET', `/agent/credential-options?teamId=${teamId.toHexString()}`)

    expect(options.status).toBe(200)
    expect(options.body).toMatchObject({ linodeAccounts: [{ accountId: linodeId.toHexString() }] })
    expect(options.body).not.toHaveProperty('zeaburProviders')

    const connectors = await call('GET', `/teams/${teamId.toHexString()}/connectors`)

    expect(connectors.status).toBe(200)
    expect(JSON.stringify(connectors.body)).toContain(linodeId.toHexString())
  })

  test('an older client can still save a selection that names the removed connector', async () => {
    const saved = await call('PATCH', `/agent/conversations/${sessionId}/credentials`, {
      teamId: teamId.toHexString(),
      firstMessage: 'hello',
      agentRuntime: 'claude-code',
      credentialAccess: { linodeAccountIds: [linodeId.toHexString()], zeaburIds: ['z-1'] },
    })

    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({
      credentialAccess: { linodeAccountIds: [linodeId.toHexString()] },
    })
    expect(saved.body).not.toHaveProperty(['credentialAccess', 'zeaburIds'])
  })

  test('the stored connection is left as it was', async () => {
    const bindings = await teamByosBindings().findOne({ _id: teamId })

    expect((bindings as unknown as Record<string, unknown>).zeaburProviders).toEqual(stored)
  })
})
