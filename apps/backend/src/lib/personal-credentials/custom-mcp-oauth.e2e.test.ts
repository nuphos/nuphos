import { createHash } from 'node:crypto'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { createTeamMcpProxyHandler } from '@/lib/mcp/proxy'
import '@/lib/test/doubles/auth-middleware'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { personalCredentialRoutes } from '@/routes/personal-credentials'
import { teamMcpServersRoutes } from '@/routes/team-mcp-servers'

import { clearCachedOAuth21Client } from './oauth21'

import type { NuphosTeamRole } from '@/lib/identity/types'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'e'.repeat(64)

type Doc = Record<string, unknown>
const tables = new Map<string, Doc[]>()
const table = (name: string) => {
  const rows = tables.get(name) ?? []

  tables.set(name, rows)

  return rows
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([field, want]) => {
    if (want && typeof want === 'object' && !Array.isArray(want) && !(want instanceof ObjectId)) {
      const ops = want as Record<string, unknown>

      if ('$exists' in ops) return (field in doc && doc[field] !== undefined) === ops.$exists
      if ('$gt' in ops) return (doc[field] as Date) > (ops.$gt as Date)
      if ('$in' in ops) return (ops.$in as unknown[]).map(String).includes(String(doc[field]))
    }

    return String(doc[field]) === String(want)
  })
}

function collection(name: string) {
  const rows = table(name)

  return {
    find: (filter: Doc) => {
      const found = rows.filter((row) => matches(row, filter))
      const cursor = {
        sort: () => cursor,
        toArray: async () => found,
      }

      return cursor
    },
    countDocuments: async (filter: Doc) => rows.filter((row) => matches(row, filter)).length,
    findOne: async (filter: Doc) => rows.find((row) => matches(row, filter)) ?? null,
    insertOne: async (doc: Doc) => {
      rows.push({ ...doc })
    },
    findOneAndDelete: async (filter: Doc) => {
      const idx = rows.findIndex((row) => matches(row, filter))

      return idx < 0 ? null : (rows.splice(idx, 1)[0] ?? null)
    },
    findOneAndUpdate: async (
      filter: Doc,
      update: { $set?: Doc; $unset?: Doc; $setOnInsert?: Doc },
      opts?: { upsert?: boolean; returnDocument?: 'before' | 'after' },
    ) => {
      const existing = rows.find((row) => matches(row, filter))

      if (existing) {
        const before = { ...existing }

        if (update.$set) Object.assign(existing, update.$set)
        if (update.$unset) for (const k of Object.keys(update.$unset)) delete existing[k]

        return opts?.returnDocument === 'before' ? before : existing
      }
      if (!opts?.upsert) return null
      const inserted = { ...filter, ...(update.$setOnInsert ?? {}), ...(update.$set ?? {}) }

      rows.push(inserted)

      return opts?.returnDocument === 'before' ? null : inserted
    },
    updateOne: async (filter: Doc, update: { $set?: Doc }) => {
      const row = rows.find((candidate) => matches(candidate, filter))

      if (row && update.$set) Object.assign(row, update.$set)
    },
    deleteOne: async (filter: Doc) => {
      const idx = rows.findIndex((row) => matches(row, filter))

      if (idx >= 0) rows.splice(idx, 1)
    },
    deleteMany: async (filter: Doc) => {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(rows[i]!, filter)) rows.splice(i, 1)
      }
    },
  }
}

useDb({ db: () => ({ collection }) as never })

const ADMIN = '64b5f1c2e4b0a1d2c3e4f501'
const ALICE = '64b5f1c2e4b0a1d2c3e4f502'
const BOB = '64b5f1c2e4b0a1d2c3e4f503'

let currentUser = ADMIN
let currentRole: NuphosTeamRole = 'ADMINISTRATOR'

useIdentity({
  authenticateToken: async (token: string) =>
    ({ user: { id: token, email: `${token}@example.com`, name: token } }) as never,
  getTeamMembership: async (userId: string) =>
    ({
      role: userId === ADMIN ? 'ADMINISTRATOR' : 'EDITOR',
      team: { name: 'E2E Team' },
    }) as never,
})

let upstream: ReturnType<typeof Bun.serve>
let upstreamOrigin = ''
const issuedCodes = new Map<string, { challenge: string; clientId: string }>()
const revokedTokens: string[] = []
let activeToken = 'access-v1'
let refreshCount = 0
// A server that refuses registration and reads Client ID Metadata Documents instead.
let readsMetadataDocument = false
const clientIdsAtTokenAndRevoke: (string | null)[] = []

const prevAllowPrivate = config.byos.outbound.allowPrivateHosts
const prevPublicBackendUrl = config.agent.publicBackendUrl

beforeAll(() => {
  upstream = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url)

      if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
        return Response.json({
          resource: `${upstreamOrigin}/mcp`,
          authorization_servers: [upstreamOrigin],
        })
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: upstreamOrigin,
          authorization_endpoint: `${upstreamOrigin}/oauth/authorize`,
          token_endpoint: `${upstreamOrigin}/oauth/token`,
          registration_endpoint: `${upstreamOrigin}/oauth/register`,
          revocation_endpoint: `${upstreamOrigin}/oauth/revoke`,
          code_challenge_methods_supported: ['S256'],
          client_id_metadata_document_supported: readsMetadataDocument,
        })
      }
      if (url.pathname === '/oauth/register' && req.method === 'POST') {
        return readsMetadataDocument
          ? Response.json({ error: 'invalid_redirect_uri' }, { status: 400 })
          : Response.json({ client_id: 'live-dcr-client' })
      }
      if (url.pathname === '/oauth/token' && req.method === 'POST') {
        const params = new URLSearchParams(await req.text())
        const grantType = params.get('grant_type')

        clientIdsAtTokenAndRevoke.push(params.get('client_id'))

        if (grantType === 'authorization_code') {
          const code = params.get('code') ?? ''
          const verifier = params.get('code_verifier') ?? ''
          const saved = issuedCodes.get(code)
          const challenge = createHash('sha256').update(verifier).digest('base64url')

          if (
            !saved ||
            saved.challenge !== challenge ||
            saved.clientId !== params.get('client_id')
          ) {
            return Response.json({ error: 'invalid_grant' }, { status: 400 })
          }
          issuedCodes.delete(code)
          activeToken = 'access-v1'

          return Response.json({
            access_token: activeToken,
            refresh_token: 'refresh-v1',
            expires_in: 3600,
          })
        }
        if (grantType === 'refresh_token') {
          refreshCount += 1
          activeToken = `access-v${String(refreshCount + 1)}`

          return Response.json({
            access_token: activeToken,
            refresh_token: `refresh-v${String(refreshCount + 1)}`,
            expires_in: 3600,
          })
        }

        return Response.json({ error: 'unsupported_grant_type' }, { status: 400 })
      }
      if (url.pathname === '/oauth/revoke' && req.method === 'POST') {
        const params = new URLSearchParams(await req.text())
        const tok = params.get('token')

        if (tok) revokedTokens.push(tok)
        clientIdsAtTokenAndRevoke.push(params.get('client_id'))

        return new Response(null, { status: 200 })
      }
      if (url.pathname === '/mcp' && req.method === 'POST') {
        const auth = req.headers.get('authorization')

        if (auth !== `Bearer ${activeToken}`) {
          return Response.json({ error: 'unauthorized' }, { status: 401 })
        }

        return Response.json({ jsonrpc: '2.0', id: 1, result: { echoedAuth: auth } })
      }

      return new Response('not found', { status: 404 })
    },
  })
  upstreamOrigin = `http://127.0.0.1:${String(upstream.port)}`
})

afterAll(() => {
  void upstream.stop(true)
  config.byos.outbound.allowPrivateHosts = prevAllowPrivate
  ;(config.agent as { publicBackendUrl: string | undefined }).publicBackendUrl =
    prevPublicBackendUrl
})

beforeEach(() => {
  tables.clear()
  issuedCodes.clear()
  revokedTokens.length = 0
  clientIdsAtTokenAndRevoke.length = 0
  refreshCount = 0
  activeToken = 'access-v1'
  clearCachedOAuth21Client()
  config.byos.outbound.allowPrivateHosts = true
  ;(config.agent as { publicBackendUrl: string | undefined }).publicBackendUrl =
    'https://api.nuphos.test'
})

afterEach(() => {
  currentUser = ADMIN
  currentRole = 'ADMINISTRATOR'
})

describe('custom MCP OAuth 2.1 end-to-end (real local HTTP OAuth + MCP server)', () => {
  test.each([
    ['dynamic registration', false],
    ['a client ID metadata document', true],
  ])('runs the full sign-in, refresh and revoke flow with %s', async (_, usesDocument) => {
    readsMetadataDocument = usesDocument
    const selectedIds: string[] = []
    const app = new Hono()

    app.onError(errorHandler)
    app.use('/teams/:teamId/mcp-servers/*', async (c, next) => {
      c.set('teamId' as never, 'team-1')
      c.set('userId' as never, currentUser)
      c.set('teamRole' as never, currentRole)
      await next()
    })
    app.route('/teams/:teamId/mcp-servers', teamMcpServersRoutes)
    app.route('/personal-credentials', personalCredentialRoutes)
    app.all(
      '/proxy/:serverId',
      async (c, next) => {
        c.set('teamId' as never, 'team-1')
        c.set('agent' as never, { userId: currentUser, sessionId: 'conv-e2e' })
        await next()
      },
      createTeamMcpProxyHandler({
        getAccess: async () => ({ mcpServerIds: selectedIds }) as never,
      }),
    )

    // 1. Admin creates an OAuth custom MCP server pointing at the live local server.
    const createdRes = await app.request('/teams/team-1/mcp-servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'LiveOAuthMcp',
        url: `${upstreamOrigin}/mcp`,
        authType: 'oauth',
      }),
    })

    expect(createdRes.status).toBe(201)
    const { mcpServer } = (await createdRes.json()) as { mcpServer: { id: string } }

    selectedIds.push(mcpServer.id)

    // 2. Non-admin member Alice lists it and starts OAuth (real RFC 9728 + 8414 + DCR).
    currentUser = ALICE
    currentRole = 'EDITOR'
    const startRes = await app.request(`/teams/team-1/mcp-servers/${mcpServer.id}/oauth/start`, {
      method: 'POST',
    })

    expect(startRes.status).toBe(200)
    const { authorizeUrl, state } = (await startRes.json()) as {
      authorizeUrl: string
      state: string
    }
    const authUrl = new URL(authorizeUrl)

    expect(authUrl.origin + authUrl.pathname).toBe(`${upstreamOrigin}/oauth/authorize`)
    const clientId = authUrl.searchParams.get('client_id') ?? ''

    if (usesDocument) {
      // What the authorization server does with a URL client_id: read it and match both values.
      const documentRes = await app.request(new URL(clientId).pathname)

      expect(await documentRes.json()).toMatchObject({
        client_id: clientId,
        redirect_uris: [authUrl.searchParams.get('redirect_uri')],
      })
    } else {
      expect(clientId).toBe('live-dcr-client')
    }
    issuedCodes.set('consent-code-1', {
      challenge: authUrl.searchParams.get('code_challenge') ?? '',
      clientId,
    })

    // 3. Browser callback with RFC 9207 iss exchanges PKCE code at the live /oauth/token endpoint.
    const cbRes = await app.request(
      `/personal-credentials/custom-mcp/callback?state=${encodeURIComponent(state)}&code=consent-code-1&iss=${encodeURIComponent(upstreamOrigin)}`,
    )

    expect(cbRes.status).toBe(200)
    const cbHtml = await cbRes.text()
    const deepLink = /nuphos:\/\/personal-credential\?[^"'\s<]+/u.exec(cbHtml)?.[0]

    expect(deepLink).toBeTruthy()
    const claimParams = new URL(deepLink!.replaceAll('&amp;', '&')).searchParams
    const claimCode = claimParams.get('code') ?? ''

    // 4. Alice claims the staged grant with her authenticated session.
    const claimRes = await app.request('/personal-credentials/custom-mcp/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${ALICE}` },
      body: JSON.stringify({ state, code: claimCode }),
    })

    expect(claimRes.status).toBe(200)

    // 5. Alice calls the MCP tool through the team proxy -> live server receives Bearer access-v1.
    const call1 = await app.request(`/proxy/${mcpServer.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }),
    })

    expect(call1.status).toBe(200)
    expect(await call1.json()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { echoedAuth: 'Bearer access-v1' },
    })

    // 6. Teammate Bob calls the same proxy -> 401 (never inherits Alice's personal token).
    currentUser = BOB
    const bobCall = await app.request(`/proxy/${mcpServer.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }),
    })

    expect(bobCall.status).toBe(401)

    // 7. Expire Alice's stored access token -> next proxy call auto-refreshes via live /oauth/token.
    currentUser = ALICE
    table('personal_credentials')[0]!.accessTokenExpiresAt = new Date(Date.now() - 10_000)
    const call2 = await app.request(`/proxy/${mcpServer.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }),
    })

    expect(call2.status).toBe(200)
    expect(refreshCount).toBe(1)
    expect(await call2.json()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { echoedAuth: 'Bearer access-v2' },
    })

    // 8. Alice disconnects -> live /oauth/revoke receives RFC 7009 revocation; next call returns 401.
    const discRes = await app.request(`/teams/team-1/mcp-servers/${mcpServer.id}/oauth`, {
      method: 'DELETE',
    })

    expect(discRes.status).toBe(204)
    expect(revokedTokens).toEqual(['access-v2'])
    // Exchange, refresh and revoke.
    expect(clientIdsAtTokenAndRevoke).toEqual([clientId, clientId, clientId])

    const call3 = await app.request(`/proxy/${mcpServer.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }),
    })

    expect(call3.status).toBe(401)
  })

  test('a refused callback tells the app which server it was for, and the OAuth error', async () => {
    const app = new Hono()

    app.onError(errorHandler)
    app.use('/teams/:teamId/mcp-servers/*', async (c, next) => {
      c.set('teamId' as never, 'team-1')
      c.set('userId' as never, ADMIN)
      c.set('teamRole' as never, 'ADMINISTRATOR')
      await next()
    })
    app.route('/teams/:teamId/mcp-servers', teamMcpServersRoutes)
    app.route('/personal-credentials', personalCredentialRoutes)

    const createdRes = await app.request('/teams/team-1/mcp-servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'RefusingMcp',
        url: `${upstreamOrigin}/mcp`,
        authType: 'oauth',
      }),
    })
    const { mcpServer } = (await createdRes.json()) as { mcpServer: { id: string } }
    const startRes = await app.request(`/teams/team-1/mcp-servers/${mcpServer.id}/oauth/start`, {
      method: 'POST',
    })
    const { state } = (await startRes.json()) as { state: string }
    // The server never issued this code, so it answers invalid_grant.
    const cbRes = await app.request(
      `/personal-credentials/custom-mcp/callback?state=${encodeURIComponent(state)}&code=unknown-code`,
    )
    const cbHtml = await cbRes.text()
    const deepLink = /nuphos:\/\/personal-credential\?[^"'\s<]+/u.exec(cbHtml)?.[0]
    const params = new URL(deepLink!.replaceAll('&amp;', '&')).searchParams

    expect(params.get('error')).toBe('invalid_grant')
    expect(params.get('state')).toBe(state)
    expect(params.get('serverId')).toBe(mcpServer.id)
    expect(cbHtml).toContain('The error was invalid_grant.')

    // The sign-in page itself can refuse too, and that answer names the server as well.
    const again = await app.request(`/teams/team-1/mcp-servers/${mcpServer.id}/oauth/start`, {
      method: 'POST',
    })
    const next = (await again.json()) as { state: string }
    const denied = await app.request(
      `/personal-credentials/custom-mcp/callback?state=${encodeURIComponent(next.state)}&error=access_denied`,
    )
    const deniedLink = /nuphos:\/\/personal-credential\?[^"'\s<]+/u.exec(await denied.text())?.[0]
    const deniedParams = new URL(deniedLink!.replaceAll('&amp;', '&')).searchParams

    expect(deniedParams.get('error')).toBe('access_denied')
    expect(deniedParams.get('serverId')).toBe(mcpServer.id)
  })
})
