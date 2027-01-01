import { createHash } from 'node:crypto'

import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { mcpResourceUrl } from '@/lib/oauth/metadata'
import { verifyAccessToken } from '@/lib/oauth/tokens'
import { useOauthConnections } from '@/lib/test/doubles/oauth-connections'
import { useOauthStore } from '@/lib/test/doubles/oauth-store'
import { createRouter } from '@/routes/registry/router'

import type { McpAuthCode, McpRefreshToken } from '@/lib/oauth/store'

const approvedAt = new Date('2026-01-01T00:00:00Z')
const VERIFIER = 'a'.repeat(43)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const refreshIssued: Record<string, unknown>[] = []
const consumed: string[] = []
const lookedUp: string[] = []
let authCode: McpAuthCode | null = null
let refreshRecord: McpRefreshToken | null = null

useOauthStore({
  consumeAuthCode: async () => authCode,
  findRefreshToken: async (token) => {
    lookedUp.push(token)

    return refreshRecord
  },
  consumeRefreshToken: async (token) => {
    if (!refreshRecord || consumed.includes(token)) return null
    consumed.push(token)

    return refreshRecord
  },
  authCodeApprovedAt: () => approvedAt,
  refreshTokenApprovedAt: () => approvedAt,
  refreshTokenIssuedAt: () => approvedAt,
  getGrantUser: async () => ({ id: 'user-1' }) as never,
  issueRefreshToken: async (params) => {
    refreshIssued.push(params as unknown as Record<string, unknown>)

    return 'refresh-next'
  },
})
useOauthConnections({
  openConnection: async () => 'grant-1',
  renewConnection: async () => 'grant-1',
})

const { registerOauthTokenRoute } = await import('./token')
const router = createRouter('/oauth', new Hono())

registerOauthTokenRoute(router)
const app = router.mount()

const accessCode = (scope: string, teamIds?: string[]) => ({
  _id: 'hash',
  clientId: 'client-1',
  userId: 'user-1',
  redirectUri: 'https://client.example/cb',
  codeChallenge: CHALLENGE,
  scope,
  ...(teamIds ? { teamIds } : {}),
  resource: mcpResourceUrl(config.auth.publicBaseUrl),
  approvedAt,
  expiresAt: new Date(Date.now() + 60_000),
})
const refreshCode = (scope: string, teamIds?: string[]) => ({
  _id: 'hash',
  clientId: 'client-1',
  userId: 'user-1',
  grantId: 'grant-1',
  scope,
  ...(teamIds ? { teamIds } : {}),
  resource: mcpResourceUrl(config.auth.publicBaseUrl),
  approvedAt,
  expiresAt: new Date(Date.now() + 60_000),
})

const token = async (fields: Record<string, string>) => {
  const response = await app.request('/token', {
    method: 'POST',
    body: new URLSearchParams(fields),
  })

  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

beforeEach(() => {
  refreshIssued.length = 0
  consumed.length = 0
  lookedUp.length = 0
  authCode = null
  refreshRecord = null
})

describe('oauth token scope and team propagation', () => {
  test('an authorization code mints a scoped, team-limited access and refresh token', async () => {
    authCode = accessCode('decisions', ['team-a'])
    const result = await token({
      grant_type: 'authorization_code',
      code: 'code-1',
      client_id: 'client-1',
      redirect_uri: 'https://client.example/cb',
      code_verifier: VERIFIER,
    })

    expect(result.status).toBe(200)
    expect(result.body.scope).toBe('decisions')
    const claims = verifyAccessToken(
      result.body.access_token as string,
      mcpResourceUrl(config.auth.publicBaseUrl),
      config.auth.publicBaseUrl,
    )

    expect(claims).toMatchObject({ scope: 'decisions', team_ids: ['team-a'] })
    expect(refreshIssued[0]).toMatchObject({ scope: 'decisions', teamIds: ['team-a'] })
  })

  test('refresh keeps the team limit and may narrow the scope but never widen it', async () => {
    refreshRecord = refreshCode('mcp decisions', ['team-a'])
    const narrowed = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-1',
      scope: 'decisions',
    })

    expect(narrowed.status).toBe(200)
    expect(narrowed.body.scope).toBe('decisions')
    expect(
      verifyAccessToken(
        narrowed.body.access_token as string,
        mcpResourceUrl(config.auth.publicBaseUrl),
        config.auth.publicBaseUrl,
      ),
    ).toMatchObject({ team_ids: ['team-a'] })

    consumed.length = 0
    refreshIssued.length = 0
    refreshRecord = refreshCode('decisions', ['team-a'])
    const widened = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-widen',
      client_id: 'client-1',
      scope: 'mcp',
    })

    expect(widened.status).toBe(400)
    expect(widened.body.error).toBe('invalid_scope')
    expect(consumed).toEqual([])
    expect(refreshIssued).toEqual([])
  })

  test('a refused scope leaves the refresh token usable', async () => {
    refreshRecord = refreshCode('decisions', ['team-a'])
    const refused = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-1',
      scope: 'mcp',
    })

    expect(refused.status).toBe(400)
    expect(refused.body.error).toBe('invalid_scope')
    expect(lookedUp).toEqual(['refresh-1'])
    expect(consumed).toEqual([])
    expect(refreshIssued).toEqual([])

    const retried = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-1',
      scope: 'decisions',
    })

    expect(retried.status).toBe(200)
    expect(consumed).toEqual(['refresh-1'])
    expect(refreshIssued[0]).toMatchObject({ scope: 'decisions', teamIds: ['team-a'] })
  })

  test('a wrong client_id leaves the refresh token usable', async () => {
    refreshRecord = refreshCode('decisions', ['team-a'])
    const refused = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-other',
    })

    expect(refused.status).toBe(400)
    expect(refused.body.error).toBe('invalid_grant')
    expect(consumed).toEqual([])

    const retried = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-1',
    })

    expect(retried.status).toBe(200)
    expect(consumed).toEqual(['refresh-1'])
  })

  test('an mcp grant can refresh with mcp and decisions, keeping the grant', async () => {
    refreshRecord = refreshCode('mcp', ['team-a'])
    const result = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-1',
      scope: 'mcp decisions',
    })

    expect(result.status).toBe(200)
    expect(result.body.scope).toBe('mcp decisions')
    expect(refreshIssued[0]).toMatchObject({ scope: 'mcp decisions', teamIds: ['team-a'] })
    expect(
      verifyAccessToken(
        result.body.access_token as string,
        mcpResourceUrl(config.auth.publicBaseUrl),
        config.auth.publicBaseUrl,
      ),
    ).toMatchObject({ scope: 'mcp decisions', team_ids: ['team-a'] })
  })

  test('an mcp grant may narrow to decisions on refresh', async () => {
    refreshRecord = refreshCode('mcp', ['team-a'])
    const result = await token({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-1',
      scope: 'decisions',
    })

    expect(result.status).toBe(200)
    expect(result.body.scope).toBe('decisions')
  })
})
