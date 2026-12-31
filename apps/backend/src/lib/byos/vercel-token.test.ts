import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'

import { exchangeVercelCode, vercelAccessToken } from './vercel-token'

// Local stand-in for Vercel's token endpoint; nothing leaves the machine.
let calls: URLSearchParams[] = []
let reply: () => { status: number; body: unknown } = () => ({ status: 200, body: {} })
let server: ReturnType<typeof Bun.serve>
const vercel = config.byos.vercel as {
  clientId?: string
  clientSecret?: string
  apiBaseUrl: string
}
const original = { ...vercel }

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      calls.push(new URLSearchParams(await request.text()))
      const { status, body } = reply()

      return Response.json(body, { status })
    },
  })
  vercel.apiBaseUrl = `http://127.0.0.1:${server.port}`
  vercel.clientId = 'oac_test'
  vercel.clientSecret = 'secret_test'
})

afterAll(() => {
  void server.stop(true)
  Object.assign(vercel, original)
})

beforeEach(() => {
  calls = []
})

describe('Vercel token client', () => {
  test('exchanges the install code and keeps its token for the first calls', async () => {
    reply = () => ({
      status: 200,
      body: { access_token: 'x', installation_id: 'icfg_1', team_id: 'team_1', user_id: 'u1' },
    })

    expect(await exchangeVercelCode('code1', 'https://app/cb')).toEqual({
      installationId: 'icfg_1',
    })
    expect(await vercelAccessToken('icfg_1')).toMatchObject({ token: 'x', teamId: 'team_1' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.get('code')).toBe('code1')
    expect(calls[0]?.get('redirect_uri')).toBe('https://app/cb')
    expect(calls[0]?.get('client_id')).toBe('oac_test')
  })

  test('renews with client_credentials once and serves the cache and concurrent callers', async () => {
    reply = () => ({ status: 200, body: { access_token: 'tok_a', expires_in: 3600 } })

    const tokens = await Promise.all([vercelAccessToken('icfg_a'), vercelAccessToken('icfg_a')])

    expect(tokens.map((t) => t.token)).toEqual(['tok_a', 'tok_a'])
    expect((await vercelAccessToken('icfg_a')).token).toBe('tok_a')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.get('grant_type')).toBe('client_credentials')
    expect(calls[0]?.get('installation_id')).toBe('icfg_a')
    expect(calls[0]?.get('scope')).toBeNull()
  })

  test('renews a token that is about to expire', async () => {
    reply = () => ({ status: 200, body: { access_token: 'short', expires_in: 60 } })
    await vercelAccessToken('icfg_b')
    reply = () => ({ status: 200, body: { access_token: 'fresh', expires_in: 3600 } })

    expect((await vercelAccessToken('icfg_b')).token).toBe('fresh')
    expect(calls).toHaveLength(2)
  })

  test('falls back to a still-valid token when renewal fails, and does not cache the failure', async () => {
    reply = () => ({ status: 200, body: { access_token: 'old', expires_in: 120 } })
    await vercelAccessToken('icfg_d')
    reply = () => ({ status: 500, body: {} })

    expect((await vercelAccessToken('icfg_d')).token).toBe('old')
    reply = () => ({ status: 200, body: { access_token: 'new', expires_in: 3600 } })

    expect((await vercelAccessToken('icfg_d')).token).toBe('new')
  })

  test('a failed first renewal is not cached', async () => {
    reply = () => ({ status: 500, body: {} })
    await expect(vercelAccessToken('icfg_e')).rejects.toMatchObject({ code: 'vercel_token_failed' })
    reply = () => ({ status: 200, body: { access_token: 'ok', expires_in: 3600 } })

    expect((await vercelAccessToken('icfg_e')).token).toBe('ok')
  })

  test.each([
    [400, 'invalid_grant', 403, 'vercel_reconnect_required'],
    [401, 'invalid_client', 503, 'vercel_not_configured'],
    [400, 'unauthorized_client', 503, 'vercel_not_configured'],
    [429, 'rate_limited', 502, 'vercel_token_failed'],
    [500, '', 502, 'vercel_token_failed'],
  ])('maps %i %s to %i %s', async (status, error, expectedStatus, code) => {
    reply = () => ({ status, body: { error } })

    await expect(vercelAccessToken(`icfg_${status}_${error}`)).rejects.toMatchObject({
      status: expectedStatus,
      code,
    })
  })

  test('refuses without client credentials', async () => {
    vercel.clientSecret = undefined

    await expect(vercelAccessToken('icfg_c')).rejects.toMatchObject({
      code: 'vercel_not_configured',
    })
    vercel.clientSecret = 'secret_test'
  })
})
