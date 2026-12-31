// The connected AI tools over the real routes and a real database: what the
// list shows, and that disconnecting one tool ends that tool and nothing else.
import { createHash, randomBytes } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { Collection, ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'

const { closeDb, connectDb, db } = await import('@/lib/db')
const { signInWithVerifiedEmail } = await import('@/lib/identity')
const { mintCliToken } = await import('@/lib/identity/cli-tokens')
const { createUserSession, listUserSessions, userSessions } =
  await import('@/lib/identity/sessions')
const { users } = await import('@/lib/identity/shared')
const connections = await import('@/lib/oauth/connections')
const { mcpConnections } = connections
const store = await import('@/lib/oauth/store')
const { signAccessToken } = await import('@/lib/oauth/tokens')
const { auth } = await import('@/routes/auth')
const { cliAuthRoutes } = await import('@/routes/cli-auth')
const { mcp } = await import('@/routes/mcp')
const { oauthRoutes } = await import('@/routes/oauth')
const { baseUrl, resourceUrl } = await import('@/routes/oauth/shared')

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const RUN = randomBytes(4).toString('hex')
const LOOPBACK = 'http://127.0.0.1:33418/callback'
const HOSTED = 'https://claude.example/callback'
const verifier = randomBytes(32).toString('base64url')
const codeChallenge = createHash('sha256').update(verifier).digest('base64url')
const app = new Hono().onError(errorHandler).route('/auth', auth).route('/auth', cliAuthRoutes)

type Row = {
  id: string
  name: string | null
  host: string | null
  local: boolean
  connectedAt: string | null
  lastUsedAt: string
}
type Tokens = { access_token: string; refresh_token: string }

let userId = ''
let session = ''
const clientIds: string[] = []

const call = (method: string, path: string, token = session) =>
  app.request(`/auth/mcp-connections${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  })

async function list(token = session): Promise<Row[]> {
  const response = await call('GET', '', token)

  expect(response.status).toBe(200)

  return ((await response.json()) as { connections: Row[] }).connections
}

const disconnect = async (clientId: string, token = session) =>
  (await call('DELETE', `/${clientId}`, token)).status

async function register(clientName: string | null = 'Claude', redirectUris = [LOOPBACK]) {
  const client = await store.registerClient({ clientName, redirectUris, scope: 'mcp' })

  clientIds.push(client._id)

  return client._id
}

/** The code a person's approval on the consent page hands the client. */
const approve = (clientId: string, redirectUri = LOOPBACK, by = userId, approvedAt = new Date()) =>
  store.issueAuthCode({
    clientId,
    userId: by,
    redirectUri,
    codeChallenge,
    scope: 'mcp',
    resource: resourceUrl(),
    approvedAt,
  })

const token = (fields: Record<string, string>) =>
  oauthRoutes.request('/token', { method: 'POST', body: new URLSearchParams(fields) })

const exchange = (clientId: string, code: string, redirectUri = LOOPBACK) =>
  token({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  })

const refresh = (clientId: string, refreshToken: string) =>
  token({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId })

async function signIn(clientId: string, redirectUri = LOOPBACK, by = userId): Promise<Tokens> {
  const response = await exchange(clientId, await approve(clientId, redirectUri, by), redirectUri)

  expect(response.status).toBe(200)

  return (await response.json()) as Tokens
}

const ping = async (accessToken: string) =>
  (
    await mcp.request('/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
  ).status

async function expectWorks(clientId: string, tokens: Tokens) {
  expect(await ping(tokens.access_token)).toBe(200)
  expect((await refresh(clientId, tokens.refresh_token)).status).toBe(200)
}

async function expectRefused(clientId: string, tokens: Tokens) {
  expect(await ping(tokens.access_token)).toBe(401)
  const response = await refresh(clientId, tokens.refresh_token)

  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
}

/** The refresh token of a client that connected before connections were recorded. */
async function legacyToken(clientId: string, issuedAt = new Date()): Promise<string> {
  const refreshToken = await store.issueRefreshToken({
    clientId,
    userId,
    grantId: '',
    scope: 'mcp',
    resource: resourceUrl(),
    approvedAt: issuedAt,
  })

  await store.mcpRefreshTokens().updateOne(
    { userId, clientId, grantId: '' },
    {
      $unset: { grantId: '', approvedAt: '' },
      $set: { expiresAt: new Date(issuedAt.getTime() + store.REFRESH_TOKEN_TTL_MS) },
    },
  )

  return refreshToken
}

const setRecord = (clientId: string, fields: Record<string, Date>) =>
  mcpConnections().updateOne({ userId, clientId }, { $set: fields })

const newUser = async (name: string) =>
  (await signInWithVerifiedEmail(`mcp-${name}-${RUN}@example.com`)).id

describe.skipIf(!process.env.TEST_MONGODB_URI)('connected AI tools', () => {
  beforeAll(async () => {
    await connectDb()
    await store.setupMcpOAuthIndexes()
    await connections.setupMcpConnectionIndexes()
  })

  beforeEach(async () => {
    userId = await newUser(randomBytes(4).toString('hex'))
    session = await createUserSession(userId)
  })

  afterAll(async () => {
    const mine = { clientId: { $in: clientIds } }

    await users().deleteMany({ email: { $regex: `^mcp-.*-${RUN}@` } })
    await store.mcpOAuthClients().deleteMany({ _id: { $in: clientIds } })
    await store.mcpAuthCodes().deleteMany(mine)
    await store.mcpRefreshTokens().deleteMany(mine)
    await mcpConnections().deleteMany(mine)
    await closeDb()
  })

  describe('the list', () => {
    test('is empty before any tool connects, and after a sign-in that was never finished', async () => {
      await approve(await register())

      expect(await list()).toEqual([])
    })

    test('shows where each tool signs in from, last used first, without any token', async () => {
      const local = await register('Codex')
      const hosted = await register(null, [HOSTED])

      await signIn(local)
      await signIn(hosted, HOSTED)
      await setRecord(local, { lastUsedAt: new Date(Date.now() - DAY) })
      const rows = await list()

      expect(rows).toEqual([
        {
          id: hosted,
          name: null,
          host: 'claude.example',
          local: false,
          connectedAt: expect.any(String),
          lastUsedAt: expect.any(String),
        },
        {
          id: local,
          name: 'Codex',
          host: null,
          local: true,
          connectedAt: expect.any(String),
          lastUsedAt: expect.any(String),
        },
      ])
    })

    test('keeps one row and the first connected date when a tool signs in again', async () => {
      const clientId = await register()

      await signIn(clientId)
      const connectedAt = new Date(Date.now() - 5 * DAY)

      await setRecord(clientId, { connectedAt })
      const again = await signIn(clientId)

      expect((await list()).map((row) => row.connectedAt)).toEqual([connectedAt.toISOString()])
      await expectWorks(clientId, again)
    })

    test('keeps two tools with the same name apart', async () => {
      const [first, second] = [await register(), await register()]

      await signIn(first)
      await signIn(second)

      const ids = (await list()).map((row) => row.id)

      expect(ids).toHaveLength(2)
      expect(new Set(ids)).toEqual(new Set([first, second]))
    })

    test('moves "last used" with a request, at most once in five minutes', async () => {
      const clientId = await register()
      const { access_token: accessToken } = await signIn(clientId)
      const usedAfter = async (age: number) => {
        const before = new Date(Date.now() - age)

        await setRecord(clientId, { lastUsedAt: before })
        expect(await ping(accessToken)).toBe(200)
        await Bun.sleep(200)
        const after = Date.parse((await list())[0]!.lastUsedAt)

        return after > before.getTime()
      }

      expect(await usedAfter(4 * MINUTE)).toBe(false)
      expect(await usedAfter(6 * MINUTE)).toBe(true)
    })

    test('includes a tool from before connections were recorded, with what is known', async () => {
      const issuedAt = new Date(Date.now() - 2 * DAY)
      const oneHost = await register('Old', [HOSTED, 'https://claude.example/other'])
      const twoHosts = await register('Unclear', [HOSTED, LOOPBACK])
      const loopbacks = await register('Local', [LOOPBACK, 'http://localhost:1/callback'])

      for (const clientId of [oneHost, twoHosts, loopbacks]) await legacyToken(clientId, issuedAt)
      const rows = new Map((await list()).map((row) => [row.id, row]))

      expect(rows.get(oneHost)).toEqual({
        id: oneHost,
        name: 'Old',
        host: 'claude.example',
        local: false,
        connectedAt: null,
        lastUsedAt: issuedAt.toISOString(),
      })
      expect(rows.get(twoHosts)).toMatchObject({ host: null, local: false })
      expect(rows.get(loopbacks)).toMatchObject({ host: null, local: true })
    })

    test('leaves out a connection whose last token expired', async () => {
      const [recorded, legacy] = [await register(), await register()]

      await signIn(recorded)
      await setRecord(recorded, { expiresAt: new Date(Date.now() - 1000) })
      await legacyToken(legacy, new Date(Date.now() - 31 * DAY))

      expect(await list()).toEqual([])
    })
  })

  describe('disconnecting', () => {
    test('refuses the access token the tool holds, on MCP and on the REST API', async () => {
      const clientId = await register()
      const { access_token: accessToken } = await signIn(clientId)

      expect(await ping(accessToken)).toBe(200)
      expect(await disconnect(clientId)).toBe(204)

      expect(await ping(accessToken)).toBe(401)
      const stream = await mcp.request('/?session_id=any', {
        headers: { Authorization: `Bearer ${accessToken}` },
      })

      expect(stream.status).toBe(401)
      expect((await call('GET', '', accessToken)).status).toBe(401)
    })

    test('refuses the refresh token the tool holds', async () => {
      const clientId = await register()
      const { refresh_token: first } = await signIn(clientId)
      const renewed = (await (await refresh(clientId, first)).json()) as Tokens

      expect(await disconnect(clientId)).toBe(204)

      const response = await refresh(clientId, renewed.refresh_token)

      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
    })

    test('ends every token of that tool at once, and an approval it had not used', async () => {
      const clientId = await register()
      const tokens = await signIn(clientId)
      const second = await signIn(clientId)
      const pending = await approve(clientId)

      expect(await disconnect(clientId)).toBe(204)

      expect(await list()).toEqual([])
      await expectRefused(clientId, tokens)
      await expectRefused(clientId, second)
      expect((await exchange(clientId, pending)).status).toBe(400)
      expect(await disconnect(clientId)).toBe(404)
    })

    test('leaves other tools, devices and CLI tokens alone', async () => {
      const [gone, kept] = [await register(), await register()]
      const cli = await mintCliToken({ userId, kind: 'personal', name: 'CLI' })
      const goneTokens = await signIn(gone)
      const keptTokens = await signIn(kept)

      expect(await disconnect(gone)).toBe(204)

      await expectRefused(gone, goneTokens)
      await expectWorks(kept, keptTokens)
      expect((await list()).map((row) => row.id)).toEqual([kept])
      expect(await listUserSessions(userId)).toHaveLength(1)
      expect(await ping(cli.token)).toBe(200)
    })

    test("does not reach another person's connection to the same tool", async () => {
      const clientId = await register()
      const other = await newUser('other')
      const theirs = await signIn(clientId, LOOPBACK, other)

      expect(await list()).toEqual([])
      expect(await disconnect(clientId)).toBe(404)

      await expectWorks(clientId, theirs)
      expect((await list(await createUserSession(other))).map((row) => row.id)).toEqual([clientId])
    })

    test('answers 404 for a tool that does not exist', async () => {
      expect(await disconnect('mcp_unknown')).toBe(404)
      expect(await mcpConnections().countDocuments({ userId })).toBe(0)
    })

    test('lets the tool sign in again, while its earlier tokens stay refused', async () => {
      const clientId = await register()
      const old = await signIn(clientId)
      const oldLegacy = await legacyToken(clientId)

      expect(await disconnect(clientId)).toBe(204)
      await Bun.sleep(5)
      const tokens = await signIn(clientId)

      await expectRefused(clientId, old)
      expect((await refresh(clientId, oldLegacy)).status).toBe(400)
      await expectWorks(clientId, tokens)
      const [row] = await list()

      expect(Date.now() - Date.parse(row!.connectedAt!)).toBeLessThan(MINUTE)
    })

    test('ends a tool from before connections were recorded', async () => {
      const clientId = await register()
      const refreshToken = await legacyToken(clientId)
      const accessToken = signAccessToken({
        userId,
        clientId,
        grantId: '',
        resource: resourceUrl(),
        issuer: baseUrl(),
        approvedAt: new Date(),
        ttlSec: 3600,
      })

      expect(await ping(accessToken)).toBe(200)
      expect(await disconnect(clientId)).toBe(204)

      expect(await list()).toEqual([])
      expect(await ping(accessToken)).toBe(401)
      expect((await refresh(clientId, refreshToken)).status).toBe(400)
    })

    test('closes a notification stream the tool holds open', async () => {
      const clientId = await register()
      const { access_token: accessToken } = await signIn(clientId)
      const sessionId = `mcp-${RUN}`

      await db()
        .collection('agent_conversations')
        .insertOne({ sessionId, userId, messageCount: 0, createdAt: new Date() })
      try {
        const response = await mcp.request(`/?session_id=${sessionId}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })

        expect(response.status).toBe(200)
        expect(await disconnect(clientId)).toBe(204)
        expect(await response.text()).toContain('access_revoked')
      } finally {
        await db().collection('agent_conversations').deleteMany({ sessionId })
      }
    }, 15_000)
  })

  describe('a request already running when the tool is disconnected', () => {
    test('cannot renew the connection with the refresh token it spent', async () => {
      const [recorded, legacy] = [await register(), await register()]
      const { refresh_token: grantToken } = await signIn(recorded)
      const legacyRefresh = await legacyToken(legacy)

      for (const [clientId, refreshToken] of [
        [recorded, grantToken],
        [legacy, legacyRefresh],
      ] as const) {
        const spent = (await store.consumeRefreshToken(refreshToken))!

        await connections.endConnection(userId, clientId)
        expect(
          await connections.renewConnection({
            userId,
            clientId,
            grantId: spent.grantId,
            issuedAt: store.refreshTokenIssuedAt(spent),
          }),
        ).toBeNull()
      }
      expect(await list()).toEqual([])
    })

    test('cannot open the connection with the code it spent', async () => {
      const clientId = await register()
      const spent = (await store.consumeAuthCode(await approve(clientId)))!

      await Bun.sleep(5)
      await connections.endConnection(userId, clientId)
      expect(
        await connections.openConnection({
          userId,
          clientId,
          redirectUri: LOOPBACK,
          approvedAt: store.authCodeApprovedAt(spent),
        }),
      ).toBeNull()
    })

    test('cannot join a later sign-in with an approval from before the disconnect', async () => {
      const clientId = await register()

      await signIn(clientId)
      const spent = (await store.consumeAuthCode(await approve(clientId)))!

      await Bun.sleep(5)
      expect(await disconnect(clientId)).toBe(204)
      await Bun.sleep(5)
      const tokens = await signIn(clientId)

      expect(
        await connections.openConnection({
          userId,
          clientId,
          redirectUri: LOOPBACK,
          approvedAt: store.authCodeApprovedAt(spent),
        }),
      ).toBeNull()
      await expectWorks(clientId, tokens)
      // Another approval from after the disconnect still joins it.
      await expectWorks(clientId, await signIn(clientId))
    })

    test('cannot finish a sign-in approved before the disconnect, even with a later code', async () => {
      const clientId = await register()

      await signIn(clientId)
      const approvedAt = new Date()

      await Bun.sleep(5)
      expect(await disconnect(clientId)).toBe(204)
      const late = await approve(clientId, LOOPBACK, userId, approvedAt)

      expect((await exchange(clientId, late)).status).toBe(400)
      expect(await list()).toEqual([])
      await expectWorks(clientId, await signIn(clientId))
    })

    test('leaves a refresh token stored after the disconnect useless, even once the tool is back', async () => {
      const clientId = await register()

      await signIn(clientId)
      const { grantId } = (await mcpConnections().findOne({ userId, clientId }))!

      expect(await disconnect(clientId)).toBe(204)
      const late = () =>
        store.issueRefreshToken({
          clientId,
          userId,
          grantId,
          scope: 'mcp',
          resource: resourceUrl(),
          approvedAt: new Date(),
        })

      expect((await refresh(clientId, await late())).status).toBe(400)
      await signIn(clientId)
      expect((await refresh(clientId, await late())).status).toBe(400)
    })
  })

  test('a sign-in approved while the disconnect is still running keeps working', async () => {
    const clientId = await register()
    const before = await signIn(clientId)
    const deleteMany = Reflect.get(Collection.prototype, 'deleteMany') as Collection['deleteMany']
    let again: Promise<{ tokens: Tokens; pending: string }> | undefined
    const signInAgain = async () => {
      await Bun.sleep(5)

      return { tokens: await signIn(clientId), pending: await approve(clientId) }
    }
    // The connection is already marked ended when its stored credentials are deleted.
    const cleanup = spyOn(Collection.prototype, 'deleteMany').mockImplementation(async function (
      this: Collection,
      ...args
    ) {
      again ??= signInAgain()
      await again

      return deleteMany.apply(this, args)
    })

    try {
      expect(await disconnect(clientId)).toBe(204)
    } finally {
      cleanup.mockRestore()
    }
    const { tokens, pending } = await again!

    await expectWorks(clientId, tokens)
    expect((await exchange(clientId, pending)).status).toBe(200)
    await expectRefused(clientId, before)
  })

  test('two first sign-ins at the same time share one connection, and both work', async () => {
    const clientId = await register()
    const both = await Promise.all([signIn(clientId), signIn(clientId)])

    expect(await list()).toHaveLength(1)
    for (const tokens of both) await expectWorks(clientId, tokens)
  })

  test('signing out everywhere ends every connection', async () => {
    const clientId = await register()
    const tokens = await signIn(clientId)

    await legacyToken(await register())
    await connections.revokeAllMcpOAuthGrants(userId)

    expect(await list()).toEqual([])
    await expectRefused(clientId, tokens)
  })

  test('a sign-in that overlaps signing out ends with it', async () => {
    const clientId = await register()
    const approvedAt = new Date()
    const insertOne = Reflect.get(Collection.prototype, 'insertOne') as Collection['insertOne']
    let signedOut = false
    // The code is already spent when the other request signs the person out.
    const spy = spyOn(Collection.prototype, 'insertOne').mockImplementation(async function (
      this: Collection,
      ...args
    ) {
      if (this.collectionName === 'mcp_oauth_connections' && !signedOut) {
        signedOut = true
        await connections.revokeAllMcpOAuthGrants(userId)
      }

      return insertOne.apply(this, args)
    })
    let tokens: Tokens

    try {
      tokens = await signIn(clientId)
    } finally {
      spy.mockRestore()
    }
    expect(signedOut).toBe(true)
    await expectRefused(clientId, tokens)
    // An approval from before it that is only stored now is refused too.
    const late = await approve(clientId, LOOPBACK, userId, approvedAt)

    expect((await exchange(clientId, late)).status).toBe(400)
    // A new approval afterwards works.
    await Bun.sleep(1100)
    await expectWorks(clientId, await signIn(clientId))
  })

  test('signing out the other devices ends every connection', async () => {
    const clientId = await register()
    const tokens = await signIn(clientId)
    const response = await app.request('/auth/sessions', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session}` },
    })

    expect(response.status).toBe(200)
    expect(await list()).toEqual([])
    await expectRefused(clientId, tokens)
    expect(await listUserSessions(userId)).toHaveLength(1)
  })

  // The clients offer the action only while another device is listed.
  test('keeps the other devices listed when the apps cannot be disconnected', async () => {
    await createUserSession(userId)
    const updateMany = Reflect.get(Collection.prototype, 'updateMany') as Collection['updateMany']
    const failing = spyOn(Collection.prototype, 'updateMany').mockImplementation(async function (
      this: Collection,
      ...args
    ) {
      if (this.collectionName === mcpConnections().collectionName) throw new Error('write failed')

      return updateMany.apply(this, args)
    })

    try {
      const response = await app.request('/auth/sessions', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session}` },
      })

      expect(response.status).toBe(500)
    } finally {
      failing.mockRestore()
    }
    expect(await listUserSessions(userId)).toHaveLength(2)
  })

  describe('only the person signed in to a session', () => {
    test('a request without a credential is refused', async () => {
      expect((await app.request('/auth/mcp-connections')).status).toBe(401)
    })

    test("a CLI token and the tool's own token can neither list nor disconnect", async () => {
      const clientId = await register()
      const tokens = await signIn(clientId)
      const cli = await mintCliToken({ userId, kind: 'personal', name: 'CLI' })

      for (const [credential, status] of [
        [cli.token, 403],
        [tokens.access_token, 401],
      ] as const) {
        expect((await call('GET', '', credential)).status).toBe(status)
        expect(await disconnect(clientId, credential)).toBe(status)
      }
      await expectWorks(clientId, tokens)
    })

    test("the tool's token cannot create a CLI token or approve a device sign-in", async () => {
      const { access_token: accessToken } = await signIn(await register())

      for (const path of ['/auth/cli-tokens', '/auth/device/approve']) {
        const response = await app.request(path, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'x', teamId: 'x', userCode: 'x' }),
        })

        expect(response.status).toBe(401)
      }
    })

    test('a session that was signed out is refused', async () => {
      const clientId = await register()
      const tokens = await signIn(clientId)

      await userSessions().deleteMany({ userId })
      expect((await call('GET', '')).status).toBe(401)
      expect(await disconnect(clientId)).toBe(401)
      await expectWorks(clientId, tokens)
    })
  })

  test('a deleted account keeps no way in', async () => {
    const clientId = await register()
    const tokens = await signIn(clientId)

    await users().updateOne({ _id: new ObjectId(userId) }, { $set: { deletedAt: new Date() } })
    await expectRefused(clientId, tokens)
  })
})
