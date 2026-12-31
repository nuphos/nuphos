import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { encryptCustomMcpSecret } from '@/lib/byos/secrets'
import { errorHandler } from '@/lib/errors'
import { OutboundBlockedError } from '@/lib/net/safe-outbound'
import { useDb } from '@/lib/test/doubles/db'
import { useHeldAccounts } from '@/lib/test/doubles/held-accounts'
import { useIdentity } from '@/lib/test/doubles/identity'

import { createTeamMcpProxyHandler } from './proxy'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { TeamMcpServer } from './team-servers'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'b'.repeat(64)

const SECRET = 'Bearer upstream-s3cret-value'
const BROKEN: EncryptedSecret = {
  v: 1,
  alg: 'A256GCM',
  keyId: 'nope',
  iv: 'aaaa',
  authTag: 'aaaa',
  ciphertext: 'aaaa',
}

type Doc = Record<string, unknown>
const rows: Doc[] = []

/** What the proxy noted, as [conversation, account]. */
const noted: [string, string][] = []

useHeldAccounts({
  handOut: async (sessionId, given) => {
    noted.push([sessionId, given.account])

    return given
  },
})
useDb({
  db: () => ({
    collection: () => ({
      findOne: async (filter: Doc) =>
        rows.find((doc) =>
          Object.entries(filter).every(([field, want]) => String(doc[field]) === String(want)),
        ) ?? null,
    }),
  }),
})

// Everyone in these tests is a team Admin; all-credentials.test.ts covers the other roles.
useIdentity({ getTeamMembership: async () => ({ role: 'ADMINISTRATOR', team: {} }) })

const allowPrivateHosts = config.byos.outbound.allowPrivateHosts

function serverDoc(overrides: Partial<TeamMcpServer> = {}): TeamMcpServer {
  return {
    _id: new ObjectId(),
    teamId: 'team-1',
    name: 'homelab',
    url: 'https://mcp.example.com/mcp',
    headers: [{ name: 'Authorization', value: encryptCustomMcpSecret(SECRET) }],
    createdBy: 'admin-1',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  }
}

function makeApp(options: {
  selectedIds: string[]
  fetch?: NonNullable<NonNullable<Parameters<typeof createTeamMcpProxyHandler>[0]>['fetch']>
  resolveOAuthToken?: NonNullable<
    NonNullable<Parameters<typeof createTeamMcpProxyHandler>[0]>['resolveOAuthToken']
  >
}) {
  const app = new Hono()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId' as never, 'team-1')
    c.set('userId' as never, 'admin-1')
    c.set('agent' as never, { userId: 'admin-1', sessionId: 'conv-1' })
    await next()
  })
  const handler = createTeamMcpProxyHandler({
    fetch: options.fetch,
    resolveOAuthToken: options.resolveOAuthToken,
    getAccess: async () =>
      ({
        mcpServerIds: options.selectedIds,
      }) as never,
  })

  app.post('/mcp-servers/:serverId', handler)
  app.get('/mcp-servers/:serverId', handler)
  app.delete('/mcp-servers/:serverId', handler)

  return app
}

beforeEach(() => {
  rows.length = 0
  config.byos.outbound.allowPrivateHosts = false
})

afterAll(() => {
  config.byos.outbound.allowPrivateHosts = allowPrivateHosts
})

describe('createTeamMcpProxyHandler', () => {
  test('forwards POST with decrypted headers via pinnedFetch and streams response', async () => {
    const server = serverDoc()

    rows.push(server as unknown as Doc)
    const calls: { url: string; method?: string; headers: Headers; body?: string }[] = []
    const app = makeApp({
      selectedIds: [server._id.toHexString()],
      fetch: async (url, init = {}) => {
        const headers = new Headers(init.headers)
        const body =
          init.body instanceof Uint8Array
            ? Buffer.from(init.body).toString('utf8')
            : (init.body ?? undefined)

        calls.push({ url, method: init.method, headers, body })

        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'mcp-session-id': 'sess-123',
          },
        })
      },
    })

    const res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer conversation-token-must-not-override',
        'mcp-session-id': 'sess-in',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }),
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('mcp-session-id')).toBe('sess-123')
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(server.url)
    expect(calls[0]?.method).toBe('POST')
    expect(calls[0]?.headers.get('authorization')).toBe(SECRET)
    expect(calls[0]?.headers.get('mcp-session-id')).toBe('sess-in')
  })

  test('refuses unselected server and foreign-team server without calling upstream', async () => {
    const own = serverDoc()
    const foreign = serverDoc({ teamId: 'team-2' })

    rows.push(own as unknown as Doc, foreign as unknown as Doc)
    let called = false
    const app = makeApp({
      selectedIds: [foreign._id.toHexString()],
      fetch: async () => {
        called = true

        return new Response('ok')
      },
    })

    const unselectedRes = await app.request(`/mcp-servers/${own._id.toHexString()}`, {
      method: 'POST',
      body: '{}',
    })

    expect(unselectedRes.status).toBe(403)
    expect(await unselectedRes.text()).not.toContain(SECRET)

    const foreignRes = await app.request(`/mcp-servers/${foreign._id.toHexString()}`, {
      method: 'POST',
      body: '{}',
    })

    expect(foreignRes.status).toBe(404)
    expect(await foreignRes.text()).not.toContain(SECRET)
    expect(called).toBe(false)
  })

  test('blocks DNS rebinding (OutboundBlockedError at call time) without leaking secrets', async () => {
    const server = serverDoc()

    rows.push(server as unknown as Doc)
    const app = makeApp({
      selectedIds: [server._id.toHexString()],
      fetch: async () => {
        throw new OutboundBlockedError(
          'Host mcp.example.com resolves to a private / loopback / reserved IP',
          400,
        )
      },
    })

    const res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
      method: 'POST',
      body: '{}',
    })
    const text = await res.text()

    expect(res.status).toBe(400)
    expect(text).toContain('outbound_blocked')
    expect(text).not.toContain(SECRET)
  })

  test('refuses upstream 3xx redirects without following or leaking Location / secrets', async () => {
    const server = serverDoc()

    rows.push(server as unknown as Doc)
    const app = makeApp({
      selectedIds: [server._id.toHexString()],
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        }),
    })

    const res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
      method: 'POST',
      body: '{}',
    })
    const text = await res.text()

    // errorHandler maps upstream 502 AppErrors to 503 so reverse proxies preserve the JSON body.
    expect(res.status).toBe(503)
    expect(res.headers.get('location')).toBeNull()
    expect(text).toContain('upstream_redirect_blocked')
    expect(text).not.toContain('169.254.169.254')
    expect(text).not.toContain(SECRET)
  })

  test('logs why the upstream dial failed, without sending it to the client', async () => {
    const server = serverDoc()

    rows.push(server as unknown as Doc)
    const app = makeApp({
      selectedIds: [server._id.toHexString()],
      fetch: async () => {
        throw Object.assign(new Error('connect ECONNREFUSED 203.0.113.7:443'), {
          code: 'ECONNREFUSED',
        })
      },
    })
    const lines: string[] = []
    const error = spyOn(console, 'error').mockImplementation((line: unknown) => {
      lines.push(String(line))
    })
    let res: Response

    try {
      res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
        method: 'POST',
        body: '{}',
      })
    } finally {
      error.mockRestore()
    }
    const text = await res.text()
    const logged = lines
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>
        } catch {
          return {}
        }
      })
      .find((entry) => entry.event === 'http.request.error')

    expect(res.status).toBe(503)
    expect(text).toContain('mcp_upstream_error')
    expect(text).not.toContain('ECONNREFUSED')
    expect(logged).toMatchObject({
      error_code: 'mcp_upstream_error',
      cause_name: 'Error',
      cause_code: 'ECONNREFUSED',
    })
    expect(String(logged?.cause_message)).toContain('ECONNREFUSED')
    expect(lines.join('\n')).not.toContain(SECRET)
  })

  test('answers 499 and reports nothing when the runtime closes the request mid-dial', async () => {
    const server = serverDoc()

    rows.push(server as unknown as Doc)
    const client = new AbortController()
    const app = makeApp({
      selectedIds: [server._id.toHexString()],
      fetch: async () => {
        client.abort()
        throw new DOMException('The operation was aborted.', 'AbortError')
      },
    })
    const lines: string[] = []
    const error = spyOn(console, 'error').mockImplementation((line: unknown) => {
      lines.push(String(line))
    })
    let res: Response

    try {
      res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
        method: 'POST',
        body: '{}',
        signal: client.signal,
      })
    } finally {
      error.mockRestore()
    }

    expect(res.status).toBe(499)
    expect(lines).toEqual([])
  })

  test('returns 503 when stored headers cannot be decrypted', async () => {
    const server = serverDoc({ headers: [{ name: 'Authorization', value: BROKEN }] })

    rows.push(server as unknown as Doc)
    const app = makeApp({
      selectedIds: [server._id.toHexString()],
      fetch: async () => {
        throw new Error('must not dial')
      },
    })

    const res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
      method: 'POST',
      body: '{}',
    })

    expect(res.status).toBe(503)
    expect(await res.text()).toContain('mcp_headers_unavailable')
  })

  test('rejects POST bodies larger than 1 MiB with 413 without dialing upstream', async () => {
    const server = serverDoc()

    rows.push(server as unknown as Doc)
    const app = makeApp({
      selectedIds: [server._id.toHexString()],
      fetch: async () => {
        throw new Error('must not dial')
      },
    })

    const res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
      method: 'POST',
      body: new Uint8Array(1024 * 1024 + 1),
    })

    expect(res.status).toBe(413)
    expect(await res.text()).toContain('payload_too_large')
  })

  test('injects the active actor personal OAuth token server-side via pinnedFetch and refuses unsigned/expired/unavailable', async () => {
    const server = { ...serverDoc(), authType: 'oauth' as const, headers: [] }

    rows.push(server as unknown as Doc)
    let seenAuth = ''
    let seenActor = ''
    const appOk = makeApp({
      selectedIds: [server._id.toHexString()],
      resolveOAuthToken: async (userId, _teamId, _serverId, expectedUrl) => {
        seenActor = userId
        expect(expectedUrl).toBe(server.url)

        return { status: 'connected', token: 'actor-personal-token', account: 'acct' }
      },
      fetch: async (_url, init) => {
        seenAuth = new Headers(init?.headers).get('authorization') ?? ''

        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })

    const okRes = await appOk.request('/mcp-servers/' + server._id.toHexString(), {
      method: 'POST',
      body: '{}',
    })

    expect(okRes.status).toBe(200)
    expect(noted.map(([, account]) => account)).toEqual(['acct'])
    expect(seenActor).toBe('admin-1')
    expect(seenAuth).toBe('Bearer actor-personal-token')

    const appUnsigned = makeApp({
      selectedIds: [server._id.toHexString()],
      resolveOAuthToken: async () => ({ status: 'not_signed_in' }),
    })
    const res401 = await appUnsigned.request('/mcp-servers/' + server._id.toHexString(), {
      method: 'POST',
      body: '{}',
    })

    expect(res401.status).toBe(401)
    expect(await res401.text()).toContain('mcp_oauth_sign_in_required')

    const appUnavailable = makeApp({
      selectedIds: [server._id.toHexString()],
      resolveOAuthToken: async () => ({ status: 'unavailable' }),
    })
    const res503 = await appUnavailable.request('/mcp-servers/' + server._id.toHexString(), {
      method: 'POST',
      body: '{}',
    })

    expect(res503.status).toBe(503)
    expect(await res503.text()).toContain('mcp_oauth_refresh_unavailable')
  })
})
