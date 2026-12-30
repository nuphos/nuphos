import { afterEach, describe, expect, test } from 'bun:test'

import {
  buildPlaudAuthorizeUrl,
  exchangePlaudCode,
  fetchPlaudUser,
  registerPlaudClient,
} from './plaud'

const realFetch = globalThis.fetch
const calls: { url: string; init?: RequestInit }[] = []

afterEach(() => {
  globalThis.fetch = realFetch
  calls.length = 0
})

function respond(body: unknown, status = 200) {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init })

    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
}

describe('Plaud OAuth', () => {
  test('does not follow a redirect from the token endpoint', async () => {
    const received: string[] = []
    const elsewhere = Bun.serve({
      port: 0,
      fetch: async (req) => {
        received.push(await req.text())

        return Response.json({ access_token: 'a' })
      },
    })
    const upstream = Bun.serve({
      port: 0,
      fetch: () => Response.redirect(elsewhere.url.href, 307),
    })

    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      realFetch(upstream.url, init)) as unknown as typeof fetch

    try {
      const exchange = exchangePlaudCode({
        clientId: 'c',
        redirectUri: 'https://api.example.com/plaud-app/callback',
        code: 'code',
        codeVerifier: 'verifier',
      })

      await expect(exchange).rejects.toThrow('Plaud /token is unreachable')
      expect(received).toEqual([])
    } finally {
      await upstream.stop(true)
      await elsewhere.stop(true)
    }
  })

  test('registers a public PKCE client for the callback', async () => {
    respond({ client_id: 'signed-client' })

    expect(await registerPlaudClient('https://api.example.com/plaud-app/callback')).toBe(
      'signed-client',
    )
    expect(calls[0]?.url).toBe('https://mcp.plaud.ai/register')
    expect(JSON.parse(calls[0]?.init?.body as string)).toMatchObject({
      redirect_uris: ['https://api.example.com/plaud-app/callback'],
      token_endpoint_auth_method: 'none',
    })
  })

  test('authorizes with an S256 challenge', () => {
    const url = new URL(
      buildPlaudAuthorizeUrl({
        clientId: 'c',
        redirectUri: 'https://api.example.com/plaud-app/callback',
        state: 's',
        codeChallenge: 'challenge',
      }),
    )

    expect(url.origin + url.pathname).toBe('https://mcp.plaud.ai/authorize')
    expect(url.searchParams.get('code_challenge')).toBe('challenge')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  })

  test('exchanges the code with the verifier and computes the expiry', async () => {
    respond({ access_token: 'a', refresh_token: 'r', expires_in: 3600 })
    const tokens = await exchangePlaudCode({
      clientId: 'c',
      redirectUri: 'https://api.example.com/plaud-app/callback',
      code: 'code',
      codeVerifier: 'verifier',
    })

    expect(tokens.accessToken).toBe('a')
    expect(tokens.refreshToken).toBe('r')
    expect(tokens.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 3500_000)
    expect(new URLSearchParams(calls[0]?.init?.body as string).get('code_verifier')).toBe(
      'verifier',
    )
  })

  function serveMcp(result: unknown, sse = false) {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (new URL(url).pathname === '/developer/api/open/third-party/users/current') {
        return new Response(null, { status: 401 })
      }
      const request = JSON.parse(init?.body as string) as { method: string; id?: number }

      if (request.method === 'initialize')
        return Response.json(
          { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } },
          { headers: { 'Mcp-Session-Id': 'session' } },
        )
      if (request.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const message = { jsonrpc: '2.0', id: request.id, result }

      return sse
        ? new Response(`data: {"method":"ping"}\n\ndata: ${JSON.stringify(message)}\n\n`, {
            headers: { 'content-type': 'text/event-stream' },
          })
        : Response.json(message)
    }) as unknown as typeof fetch
  }

  test('binds the MCP identity in the negotiated session without using REST', async () => {
    serveMcp({ structuredContent: { id: 'u1', nickname: 'Ada', email: 'ada@example.com' } })
    expect(await fetchPlaudUser('a')).toEqual({ id: 'u1', name: 'Ada', email: 'ada@example.com' })
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill('https://mcp.plaud.ai/mcp'))
    expect(JSON.parse(calls[1]?.init?.body as string)).toEqual({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    })
    expect(calls[2]?.init?.headers).toMatchObject({
      Authorization: 'Bearer a',
      'Mcp-Session-Id': 'session',
      'MCP-Protocol-Version': '2025-03-26',
    })
    expect(JSON.parse(calls[2]?.init?.body as string)).toMatchObject({
      method: 'tools/call',
      params: { name: 'get_current_user', arguments: {} },
    })
  })

  test('reads a JSON text result in an SSE stream', async () => {
    serveMcp({ content: [{ type: 'text', text: '{"data":{"id":"u2"}}' }] }, true)
    expect(await fetchPlaudUser('a')).toEqual({ id: 'u2', name: null, email: null })
  })

  test('rejects empty identities and never exposes tool errors', async () => {
    serveMcp({ structuredContent: { id: ' ' } })
    await expect(fetchPlaudUser('a')).rejects.toThrow('authorising user')
    serveMcp({ isError: true, content: [{ type: 'text', text: 'sensitive' }] })
    await expect(fetchPlaudUser('a')).rejects.toThrow(/^Plaud MCP get_current_user failed$/)
  })

  test('surfaces a rejected token exchange', async () => {
    respond({ error: 'invalid_grant' }, 400)

    await expect(
      exchangePlaudCode({ clientId: 'c', redirectUri: 'r', code: 'x', codeVerifier: 'v' }),
    ).rejects.toThrow('400')
  })
})
