import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { mintPreviewMcpToken, verifyPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { config } from '@/config'
import { mcpResourceUrl } from '@/lib/oauth/metadata'
import { signAccessToken } from '@/lib/oauth/tokens'
import { useOauthConnections } from '@/lib/test/doubles/oauth-connections'
import { useOauthStore } from '@/lib/test/doubles/oauth-store'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'
import { createRouter } from '@/routes/registry/router'

import { registerOauthRevokeRoute } from './revoke'

const revoked: { jti: string; exp: number; reason: string }[] = []
const ended: { userId: string; clientId: string }[] = []
const live: { userId: string; clientId: string; grantId?: string }[] = []
const refreshRecords = new Map<
  string,
  { userId: string; clientId: string; grantId: string; expiresAt: Date }
>()
let lookupFails = false

useTokenRevocation({
  revokeToken: async (jti, exp, reason) => {
    revoked.push({ jti, exp, reason })

    return 1
  },
})
useOauthConnections({
  isConnectionLive: async (ref) =>
    live.some((entry) => entry.userId === ref.userId && entry.clientId === ref.clientId),
  endConnection: async (userId, clientId) => {
    ended.push({ userId, clientId })

    return true
  },
})
useOauthStore({
  findRefreshToken: async (token) => {
    if (lookupFails) throw new Error('database unavailable')

    return (refreshRecords.get(token) as never) ?? null
  },
  refreshTokenIssuedAt: () => new Date(),
})

const router = createRouter('/oauth', new Hono())

registerOauthRevokeRoute(router)

const app = router.mount()

beforeEach(() => {
  revoked.length = 0
  ended.length = 0
  live.length = 0
  refreshRecords.clear()
  lookupFails = false
})

const accessToken = (userId = 'u1', clientId = 'client-1') =>
  signAccessToken({
    userId,
    clientId,
    grantId: 'grant-1',
    resource: mcpResourceUrl(config.auth.publicBaseUrl),
    issuer: config.auth.publicBaseUrl,
    approvedAt: new Date(),
    ttlSec: 60,
  })

const revoke = (token?: string) =>
  app.request('/revoke', {
    method: 'POST',
    body: new URLSearchParams(token === undefined ? {} : { token }),
  })

test('the holder of a conversation token can revoke it', async () => {
  const token = await mintPreviewMcpToken({
    userId: 'u',
    sessionId: 'conv-1',
    teamId: 'team-1',
    apiOrigin: 'https://backend.test',
  })
  const claims = verifyPreviewMcpToken(token)
  const res = await revoke(token)

  expect(res.status).toBe(200)
  expect(revoked).toEqual([{ jti: claims!.jti!, exp: claims!.exp, reason: 'holder' }])
})

test('an unknown token is not an error (RFC 7009), a missing one is', async () => {
  expect((await revoke('not-a-token')).status).toBe(200)
  expect((await revoke('a'.repeat(43))).status).toBe(200)
  expect(revoked).toEqual([])
  expect((await revoke()).status).toBe(400)
})

test('revoking an MCP access token ends its connection grant', async () => {
  live.push({ userId: 'u1', clientId: 'client-1' })
  const response = await revoke(accessToken())

  expect(response.status).toBe(200)
  expect(ended).toEqual([{ userId: 'u1', clientId: 'client-1' }])
  expect(revoked).toEqual([])
})

test('revoking a refresh token ends its connection grant, and an already-ended grant is a no-op', async () => {
  const token = 'b'.repeat(43)

  refreshRecords.set(token, {
    userId: 'u1',
    clientId: 'client-1',
    grantId: 'grant-1',
    expiresAt: new Date(Date.now() + 60_000),
  })
  live.push({ userId: 'u1', clientId: 'client-1' })
  expect((await revoke(token)).status).toBe(200)
  expect(ended).toEqual([{ userId: 'u1', clientId: 'client-1' }])

  ended.length = 0
  live.length = 0
  expect((await revoke(token)).status).toBe(200)
  expect(ended).toEqual([])
})

test('revoking an already-revoked access token is still 200 OK', async () => {
  const token = accessToken()

  expect((await revoke(token)).status).toBe(200)
  expect((await revoke(token)).status).toBe(200)
})

test('a failed refresh-token lookup returns a 5xx instead of 200 OK', async () => {
  lookupFails = true
  const response = await revoke('c'.repeat(43))

  expect(response.status).toBeGreaterThanOrEqual(500)
  expect(await response.json()).toMatchObject({ error: 'server_error' })
})

test('an unknown refresh token is still 200 OK even when lookups work', async () => {
  const response = await revoke('d'.repeat(43))

  expect(response.status).toBe(200)
})
