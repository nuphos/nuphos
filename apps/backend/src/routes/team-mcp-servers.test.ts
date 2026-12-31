import dns from 'node:dns/promises'

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { decryptCustomMcpSecret } from '@/lib/byos/secrets'
import { errorHandler } from '@/lib/errors'
import { connectionCheckLimits } from '@/lib/mcp/connection-check'
import { setupTeamMcpServerIndexes } from '@/lib/mcp/team-servers'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { teamMcpServersRoutes } from './team-mcp-servers'

import type { NuphosTeamRole } from '@/lib/identity/types'
import type { TeamMcpServer } from '@/lib/mcp/team-servers'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'b'.repeat(64)

type Doc = Record<string, unknown>
const tables = new Map<string, Doc[]>()
const createdIndexes: { spec: Doc; options: Doc }[] = []
const table = (name: string) => {
  const rows = tables.get(name) ?? []

  tables.set(name, rows)

  return rows
}
const matches = (doc: Doc, filter: Doc) =>
  Object.entries(filter).every(([field, want]) => {
    if (want && typeof want === 'object' && '$in' in (want as Doc)) {
      return (want as { $in: unknown[] }).$in.map(String).includes(String(doc[field]))
    }

    return String(doc[field]) === String(want)
  })

function collection(name: string) {
  const rows = table(name)

  return {
    find: (filter: Doc) => {
      const found = rows.filter((row) => matches(row, filter))
      const cursor = {
        sort: (spec: Doc) => {
          const [field, direction] = Object.entries(spec)[0] ?? []

          if (field) {
            found.sort((left, right) => {
              if (left[field] === right[field]) return 0
              const order = String(left[field]) > String(right[field]) ? 1 : -1

              return direction === -1 ? -order : order
            })
          }

          return cursor
        },
        toArray: () => found,
      }

      return cursor
    },
    countDocuments: (filter: Doc) => rows.filter((row) => matches(row, filter)).length,
    insertOne: (doc: Doc) => {
      rows.push(doc)
    },
    findOne: (filter: Doc) => rows.find((row) => matches(row, filter)) ?? null,
    findOneAndUpdate: (filter: Doc, update: { $set?: Doc; $unset?: Doc }) => {
      const row = rows.find((candidate) => matches(candidate, filter))

      if (!row) return null
      if (update.$set) Object.assign(row, update.$set)
      if (update.$unset) for (const k of Object.keys(update.$unset)) delete row[k]

      return row
    },
    findOneAndDelete: (filter: Doc) => {
      const index = rows.findIndex((row) => matches(row, filter))

      if (index < 0) return null

      return rows.splice(index, 1)[0] ?? null
    },
    deleteOne: (filter: Doc) => {
      const index = rows.findIndex((row) => matches(row, filter))

      if (index >= 0) rows.splice(index, 1)
    },
    deleteMany: (filter: Doc) => {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(rows[i]!, filter)) rows.splice(i, 1)
      }
    },
    createIndex: async (spec: Doc, options: Doc) => {
      createdIndexes.push({ spec, options })
    },
  }
}

useDb({ db: () => ({ collection }) })

let role: NuphosTeamRole = 'ADMINISTRATOR'
let fromConversation = false

useIdentity({
  getTeamMembership: () => ({ role, team: {} }),
})
const app = new Hono()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('teamId' as never, 'team-1')
  c.set('userId' as never, 'admin-1')
  c.set('teamRole' as never, role)
  if (fromConversation)
    c.set('conversationAgent' as never, { userId: 'admin-1', sessionId: 'conv-1' } as never)
  await next()
})
app.route('/mcp-servers', teamMcpServersRoutes)

const call = (method: string, path: string, body?: unknown) =>
  app.request(`/mcp-servers${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const SECRET = 'Bearer s3cret-value'
// eslint-disable-next-line sonarjs/no-clear-text-protocols -- fixture URL, never requested
const PRIVATE_HTTP = 'http://10.1.2.3/mcp'
const PUBLIC_HTTP = 'http://mcp.example.com/mcp'
const allowPrivateHosts = config.byos.outbound.allowPrivateHosts
const valid = {
  name: 'Homelab',
  url: 'https://mcp.example.com/mcp',
  headers: [{ name: 'Authorization', value: SECRET }],
}

const stored = () => table('team_mcp_servers')[0] as unknown as TeamMcpServer
const bodyOf = async (res: Response) => JSON.stringify(await res.json())

async function create(body: unknown = valid): Promise<{ id: string; raw: string }> {
  const res = await call('POST', '', body)
  const raw = await bodyOf(res)

  expect(res.status).toBe(201)

  return { id: (JSON.parse(raw) as { mcpServer: { id: string } }).mcpServer.id, raw }
}

beforeEach(() => {
  tables.clear()
  createdIndexes.length = 0
  role = 'ADMINISTRATOR'
  fromConversation = false
  config.byos.outbound.allowPrivateHosts = false
})

afterAll(() => {
  config.byos.outbound.allowPrivateHosts = allowPrivateHosts
})

describe('team MCP server routes', () => {
  test('only administrators can create/update/delete MCP servers; members only see OAuth servers', async () => {
    await create(valid)
    await create({ name: 'OAuthMcp', url: 'https://oauth.example.com/mcp', authType: 'oauth' })
    for (const denied of ['VIEWER', 'EDITOR'] as const) {
      role = denied
      const listed = await call('GET', '')

      expect(listed.status).toBe(200)
      const data = JSON.parse(await bodyOf(listed)) as {
        mcpServers: { name: string; authType: string; oauth?: unknown; oauthStatus?: string }[]
      }

      expect(data.mcpServers.map((s) => s.name)).toEqual(['OAuthMcp'])
      expect(data.mcpServers[0]?.authType).toBe('oauth')
      expect(data.mcpServers[0]?.oauthStatus).toBe('not_signed_in')
      expect(data.mcpServers[0]?.oauth).toBeUndefined()
      expect((await call('POST', '', valid)).status).toBe(403)
      expect((await call('PATCH', '/abc', { name: 'x' })).status).toBe(403)
      expect((await call('DELETE', '/abc')).status).toBe(403)
    }
  })

  test('gives every member the OAuth redirect URL, or null without a public HTTPS address', async () => {
    const agent = config.agent as { publicBackendUrl: string | undefined }
    const previous = agent.publicBackendUrl

    role = 'VIEWER'
    try {
      agent.publicBackendUrl = 'https://api.nuphos.test'
      const res = await call('GET', '/oauth-callback')

      expect(res.status).toBe(200)
      expect(JSON.parse(await bodyOf(res))).toEqual({
        redirectUri: 'https://api.nuphos.test/personal-credentials/custom-mcp/callback',
      })

      agent.publicBackendUrl = 'http://localhost:8787'
      expect(JSON.parse(await bodyOf(await call('GET', '/oauth-callback')))).toEqual({
        redirectUri: null,
      })
    } finally {
      agent.publicBackendUrl = previous
    }
  })

  test('creates, lists, updates and deletes a server without returning header values', async () => {
    const created = await create()

    expect(stored().createdBy).toBe('admin-1')
    expect(stored().teamId).toBe('team-1')
    expect(JSON.stringify(stored().headers)).not.toContain(SECRET)
    expect(decryptCustomMcpSecret(stored().headers[0]!.value)).toBe(SECRET)
    expect(created.raw).not.toContain(SECRET)
    expect(created.raw).not.toContain('ciphertext')
    expect(JSON.parse(created.raw)).toMatchObject({
      mcpServer: { name: 'Homelab', url: valid.url, headers: ['Authorization'] },
    })

    const listed = await call('GET', '')
    const listedRaw = await bodyOf(listed)

    expect(listed.status).toBe(200)
    expect(JSON.parse(listedRaw)).toMatchObject({
      mcpServers: [{ id: created.id, headers: ['Authorization'] }],
    })
    expect(listedRaw).not.toContain(SECRET)

    const before = stored().headers[0]!.value
    const updated = await call('PATCH', `/${created.id}`, {
      name: 'Ops',
      headers: [{ name: 'authorization' }, { name: 'X-Team', value: 'ops' }],
    })
    const updatedRaw = await bodyOf(updated)

    expect(updated.status).toBe(200)
    expect(stored().headers.map((header) => header.name)).toEqual(['authorization', 'X-Team'])
    expect(stored().headers[0]!.value).toEqual(before)
    expect(decryptCustomMcpSecret(stored().headers[1]!.value)).toBe('ops')
    expect(updatedRaw).not.toContain(SECRET)
    expect(updatedRaw).not.toContain('ops')
    expect(JSON.parse(updatedRaw)).toMatchObject({
      mcpServer: { name: 'Ops', headers: ['authorization', 'X-Team'] },
    })

    const replaced = await call('PATCH', `/${created.id}`, {
      headers: [{ name: 'Authorization', value: 'Bearer rotated-secret' }],
    })
    const replacedRaw = await bodyOf(replaced)

    expect(replaced.status).toBe(200)
    expect(decryptCustomMcpSecret(stored().headers[0]!.value)).toBe('Bearer rotated-secret')
    expect(replacedRaw).not.toContain('rotated-secret')
    expect(replacedRaw).not.toContain(SECRET)

    expect((await call('DELETE', `/${created.id}`)).status).toBe(200)
    expect(table('team_mcp_servers')).toHaveLength(0)
    expect((await call('DELETE', `/${created.id}`)).status).toBe(404)
    expect((await call('GET', '')).status).toBe(200)
    expect(await bodyOf(await call('GET', ''))).toBe('{"mcpServers":[]}')
  })

  test('an agent conversation lists a URL without the user info or query a token may hide in', async () => {
    // Writes refuse such a URL now; a row stored before that rule may still have one.
    const url = 'https://user:pw@mcp.example.com/mcp?token=abc#frag'

    expect((await call('POST', '', { name: 'Tokened', url })).status).toBe(400)
    await create({ name: 'Tokened', url: 'https://mcp.example.com/mcp' })
    stored().url = url
    const listed = async () =>
      ((await (await call('GET', '')).json()) as { mcpServers: { url: string }[] }).mcpServers

    expect((await listed())[0]!.url).toBe(url)
    fromConversation = true
    expect((await listed())[0]!.url).toBe('https://mcp.example.com/mcp')
  })

  test('a header omitted from an update must already be stored', async () => {
    const { id } = await create()
    const missing = await call('PATCH', `/${id}`, { headers: [{ name: 'X-New' }] })
    const raw = await bodyOf(missing)

    expect(missing.status).toBe(400)
    expect(raw).not.toContain(SECRET)
    expect(stored().headers).toHaveLength(1)
  })

  test.each([
    ['a private address', 'https://127.0.0.1/mcp'],
    ['a lan address', PRIVATE_HTTP],
    ['localhost', 'https://localhost/mcp'],
    ['an ipv6 loopback', 'https://[::1]/mcp'],
    ['a blocked service address', 'https://34.118.230.5/mcp'],
    ['a non-http URL', 'file:///tmp/mcp'],
    ['embedded credentials', 'https://user:s3cret-value@mcp.example.com/mcp'],
    ['a public http URL', PUBLIC_HTTP],
    ['a query token', 'https://mcp.example.com/mcp?access_token=query-token'],
    ['a fragment token', 'https://mcp.example.com/mcp#query-token'],
  ])('rejects %s', async (_label, url) => {
    const res = await call('POST', '', { ...valid, url })
    const raw = await bodyOf(res)

    expect(res.status).toBe(400)
    expect(raw).not.toContain(SECRET)
    expect(raw).not.toContain('s3cret-value')
    expect(raw).not.toContain('query-token')
    expect(table('team_mcp_servers')).toHaveLength(0)
  })

  test('accepts a public URL and a private URL only when the deployment allows it', async () => {
    const created = await create()

    expect(created.raw).not.toContain(SECRET)
    const blockedUpdate = await call('PATCH', `/${created.id}`, { url: 'https://192.168.1.9/mcp' })

    expect(blockedUpdate.status).toBe(400)
    expect(await bodyOf(blockedUpdate)).not.toContain(SECRET)
    expect(stored().url).toBe(valid.url)

    config.byos.outbound.allowPrivateHosts = true
    const publicHttp = await call('POST', '', { ...valid, name: 'Cleartext', url: PUBLIC_HTTP })

    expect(publicHttp.status).toBe(400)
    expect(await bodyOf(publicHttp)).not.toContain(SECRET)
    expect(table('team_mcp_servers')).toHaveLength(1)

    const allowed = await call('POST', '', {
      ...valid,
      name: 'Tailnet',
      url: PRIVATE_HTTP,
    })
    const raw = await bodyOf(allowed)

    expect(allowed.status).toBe(201)
    expect(JSON.parse(raw)).toMatchObject({ mcpServer: { url: PRIVATE_HTTP } })
    expect(raw).not.toContain(SECRET)
    expect(table('team_mcp_servers')).toHaveLength(2)
  })

  test.each([
    ['a reserved header', { headers: [{ name: 'Content-Type', value: 'application/json' }] }],
    ['a header with a newline', { headers: [{ name: 'X-Key', value: 'a\r\nb' }] }],
    [
      'a duplicate header',
      {
        headers: [
          { name: 'X-Key', value: 'a' },
          { name: 'x-key', value: 'b' },
        ],
      },
    ],
  ])('rejects %s', async (_label, patch) => {
    const res = await call('POST', '', { ...valid, ...patch })

    expect(res.status).toBe(400)
    expect(await bodyOf(res)).not.toContain(SECRET)
  })

  test('an empty header list clears stored headers', async () => {
    const { id } = await create()
    const res = await call('PATCH', `/${id}`, { headers: [] })
    const raw = await bodyOf(res)

    expect(res.status).toBe(200)
    expect(stored().headers).toEqual([])
    expect(JSON.parse(raw)).toMatchObject({ mcpServer: { headers: [] } })
    expect(raw).not.toContain(SECRET)
  })

  test('a team can store at most 20 servers', async () => {
    for (let index = 0; index < 20; index += 1) {
      const res = await call('POST', '', { ...valid, name: `server-${String(index)}` })

      expect(res.status).toBe(201)
      expect(await bodyOf(res)).not.toContain(SECRET)
    }
    const extra = await call('POST', '', { ...valid, name: 'overflow' })
    const raw = await bodyOf(extra)

    expect(extra.status).toBe(409)
    expect(raw).not.toContain(SECRET)
    expect(table('team_mcp_servers')).toHaveLength(20)
  })

  test.each([
    'nuphos-credentials',
    'Nuphos-Tools',
    'NUPHOS-CREDENTIALS',
    'nuphos-tools_nuphos',
    'nuphos-tools-2',
    'nuphos_tools',
    'NuphosTools',
    'nuphos-desktop',
    'nuphos_desktop',
    'nuphos',
  ])('rejects the built-in server name %s', async (name) => {
    const created = await call('POST', '', { ...valid, name })
    const raw = await bodyOf(created)

    expect(created.status).toBe(400)
    expect(raw).toContain('reserved')
    expect(raw).not.toContain(SECRET)
    expect(table('team_mcp_servers')).toHaveLength(0)

    const { id } = await create()
    const renamed = await call('PATCH', `/${id}`, { name })

    expect(renamed.status).toBe(400)
    expect(await bodyOf(renamed)).not.toContain(SECRET)
    expect(stored().name).toBe('Homelab')
  })

  test.each(['nuphos', 'nuphos-tools_x'])('a server saved as %s is still edited', async (name) => {
    const { id } = await create()

    stored().name = name
    const url = 'https://mcp.example.com/v2/mcp'
    const edited = await call('PATCH', `/${id}`, { name, url })

    expect(edited.status).toBe(200)
    expect(stored()).toMatchObject({ name, url })
    expect((await call('PATCH', `/${id}`, { name: 'nuphos_tools' })).status).toBe(400)
    expect((await call('PATCH', `/${id}`, { name: 'nuphos-toolbox' })).status).toBe(200)
  })

  test('a server from another team is invisible', async () => {
    const { id } = await create()

    table('team_mcp_servers').push({
      ...(stored() as unknown as Doc),
      _id: 'other',
      teamId: 'team-2',
      name: 'Elsewhere',
    })
    const listed = JSON.parse(await bodyOf(await call('GET', ''))) as {
      mcpServers: { name: string }[]
    }

    expect(listed.mcpServers.map((server) => server.name)).toEqual(['Homelab'])
    expect((await call('DELETE', `/${id}`)).status).toBe(200)
    expect(table('team_mcp_servers')).toHaveLength(1)
    expect(table('team_mcp_servers')[0]).toMatchObject({ teamId: 'team-2' })
  })

  test('changing url on PATCH drops stored headers or requires new values', async () => {
    const { id } = await create()
    const originalHeader = stored().headers[0]!.value

    // Same URL keeps stored headers when omitted or sent without a value.
    const sameUrl = await call('PATCH', `/${id}`, {
      url: valid.url,
      headers: [{ name: 'Authorization' }],
    })

    expect(sameUrl.status).toBe(200)
    expect(stored().headers[0]!.value).toEqual(originalHeader)

    // New URL + header without a value is rejected and leaves stored server intact.
    const missingValue = await call('PATCH', `/${id}`, {
      url: 'https://other.example.com/mcp',
      headers: [{ name: 'Authorization' }],
    })

    expect(missingValue.status).toBe(400)
    expect(await bodyOf(missingValue)).not.toContain(SECRET)
    expect(stored().url).toBe(valid.url)
    expect(stored().headers[0]!.value).toEqual(originalHeader)

    // New URL without headers drops stored headers so secrets are never sent to a new host.
    const dropped = await call('PATCH', `/${id}`, {
      url: 'https://other.example.com/mcp',
    })

    expect(dropped.status).toBe(200)
    expect(stored().url).toBe('https://other.example.com/mcp')
    expect(stored().headers).toEqual([])

    // New URL with explicit new header value stores the new secret.
    const reentered = await call('PATCH', `/${id}`, {
      url: 'https://third.example.com/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer fresh-secret' }],
    })

    expect(reentered.status).toBe(200)
    expect(stored().url).toBe('https://third.example.com/mcp')
    expect(decryptCustomMcpSecret(stored().headers[0]!.value)).toBe('Bearer fresh-secret')
  })

  test.each(['my server', 'a.b', 'a/b', '-leading-dash', '_leading_under', 'foo:bar'])(
    'rejects invalid server name %s',
    async (name) => {
      const res = await call('POST', '', { ...valid, name })

      expect(res.status).toBe(400)
      expect(await bodyOf(res)).not.toContain(SECRET)
      expect(table('team_mcp_servers')).toHaveLength(0)
    },
  )

  test('enforces case-insensitive unique server names per team and registers unique index', async () => {
    await setupTeamMcpServerIndexes()
    expect(createdIndexes).toContainEqual({
      spec: { teamId: 1, name: 1 },
      options: {
        name: 'team_mcp_servers_team_name_unique',
        unique: true,
        collation: { locale: 'en', strength: 2 },
      },
    })

    const first = await create({ ...valid, name: 'Homelab' })
    const dupCreate = await call('POST', '', { ...valid, name: 'homelab' })

    expect(dupCreate.status).toBe(409)
    expect(await bodyOf(dupCreate)).toContain('mcp_server_name_taken')

    // Another team may use the same name.
    table('team_mcp_servers').push({
      ...(stored() as unknown as Doc),
      _id: 'other-team-doc',
      teamId: 'team-2',
      name: 'Ops',
    })
    const second = await create({ ...valid, name: 'Ops' })

    // Renaming second to collide with first (different case) fails with 409.
    const dupPatch = await call('PATCH', `/${second.id}`, { name: 'HOMELAB' })

    expect(dupPatch.status).toBe(409)

    // Renaming first to a different casing of its own name succeeds.
    const selfCase = await call('PATCH', `/${first.id}`, { name: 'homelab' })

    expect(selfCase.status).toBe(200)
  })

  test('manages OAuth custom MCP servers, hides clientSecret, revokes grants on switch/URL change, and blocks conversation agents on OAuth routes', async () => {
    const created = await create({
      name: 'OAuthServer',
      url: 'https://oauth.example.com/mcp',
      authType: 'oauth',
      oauth: { clientId: 'cid-1', clientSecret: 'csec-top-secret', scopes: ['read'] },
    })

    expect(created.raw).not.toContain('csec-top-secret')
    expect(JSON.parse(created.raw)).toMatchObject({
      mcpServer: {
        name: 'OAuthServer',
        authType: 'oauth',
        oauthStatus: 'not_signed_in',
        oauth: { clientId: 'cid-1', hasClientSecret: true, scopes: ['read'] },
      },
    })

    table('personal_credentials').push(
      {
        _id: 'g1',
        userId: 'admin-1',
        provider: 'custom-mcp',
        teamId: 'team-1',
        customMcpServerId: created.id,
        customMcpServerUrl: 'https://oauth.example.com/mcp',
      },
      {
        _id: 'g2',
        userId: 'member-2',
        provider: 'custom-mcp',
        teamId: 'team-1',
        customMcpServerId: created.id,
        customMcpServerUrl: 'https://oauth.example.com/mcp',
      },
    )
    const listed = JSON.parse(await bodyOf(await call('GET', ''))) as {
      mcpServers: { id: string; oauthStatus?: string }[]
    }

    expect(listed.mcpServers[0]?.oauthStatus).toBe('connected')

    fromConversation = true
    expect((await call('POST', '/' + created.id + '/oauth/start')).status).toBe(403)
    expect((await call('DELETE', '/' + created.id + '/oauth')).status).toBe(403)
    fromConversation = false

    const urlPatched = await call('PATCH', '/' + created.id, {
      url: 'https://oauth-v2.example.com/mcp',
    })

    expect(urlPatched.status).toBe(200)
    expect(table('personal_credentials')).toHaveLength(0)
    expect(JSON.parse(await bodyOf(urlPatched))).toMatchObject({
      mcpServer: { oauth: { hasClientSecret: false }, oauthStatus: 'not_signed_in' },
    })

    table('personal_credentials').push({
      _id: 'g3',
      userId: 'admin-1',
      provider: 'custom-mcp',
      teamId: 'team-1',
      customMcpServerId: created.id,
    })
    const switched = await call('PATCH', '/' + created.id, { authType: 'headers' })

    expect(switched.status).toBe(200)
    expect(table('personal_credentials')).toHaveLength(0)
    expect(JSON.parse(await bodyOf(switched))).toMatchObject({
      mcpServer: { authType: 'headers', headers: [] },
    })
  })
})

describe('POST /mcp-servers/:id/test', () => {
  let offersSignIn = false
  let hangDiscovery = false
  let authorizationServer: string | undefined
  let authenticated = 0
  let restoreLookup: (() => void) | undefined
  const limits = { ...connectionCheckLimits }
  const fake = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const { origin, pathname } = new URL(req.url)

      if (hangDiscovery && pathname.startsWith('/.well-known/')) return new Promise<never>(() => {})
      if (pathname === '/slow') await Bun.sleep(400)
      if (pathname.startsWith('/.well-known/oauth-protected-resource') && authorizationServer) {
        return Response.json({ authorization_servers: [authorizationServer] })
      }
      if (req.headers.get('authorization') === SECRET) authenticated += 1
      if (pathname === '/endless') {
        const { id = 0 } = (await req.json()) as { id?: number }

        await Bun.sleep(100)

        return Response.json({ jsonrpc: '2.0', id, result: { tools: [], nextCursor: String(id) } })
      }
      if (pathname.startsWith('/.well-known/oauth-authorization-server') && offersSignIn) {
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
        })
      }
      if (pathname === '/html') return new Response('<html></html>')
      if (pathname.startsWith('/stalled-')) {
        // The status and headers arrive, and the body never ends.
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{'))
            },
          }),
          { status: Number(pathname.slice('/stalled-'.length)) },
        )
      }
      if (pathname === '/forbidden') return new Response(SECRET, { status: 403 })
      if (pathname !== '/mcp' && pathname !== '/slow') return new Response(SECRET, { status: 404 })
      // Echoes what it was sent, as a careless server might.
      if (req.headers.get('authorization') !== SECRET) {
        return new Response(req.headers.get('authorization'), { status: 401 })
      }
      const { id, method } = (await req.json()) as { id?: number; method: string }

      if (id === undefined) return new Response(null, { status: 202 })

      return Response.json({
        jsonrpc: '2.0',
        id,
        result: method === 'tools/list' ? { tools: [{ name: 'ping' }] } : {},
      })
    },
  })
  const fakeUrl = (path: string) => `http://127.0.0.1:${String(fake.port)}${path}`
  const agent = config.agent as { publicBackendUrl: string | undefined }
  const publicBackendUrl = agent.publicBackendUrl

  beforeEach(() => {
    config.byos.outbound.allowPrivateHosts = true
    agent.publicBackendUrl = 'https://api.nuphos.test'
    offersSignIn = false
    hangDiscovery = false
    authorizationServer = undefined
    authenticated = 0
    Object.assign(connectionCheckLimits, limits)
  })

  afterEach(() => {
    restoreLookup?.()
    restoreLookup = undefined
  })

  afterAll(async () => {
    Object.assign(connectionCheckLimits, limits)
    agent.publicBackendUrl = publicBackendUrl
    await fake.stop(true)
  })

  /** Answers lookups of `host` with loopback, but only after `delay` settles. */
  function delayLookup(host: string, delay: () => Promise<unknown>) {
    const real = dns.lookup.bind(dns) as (name: string, options: object) => Promise<unknown>
    const spy = spyOn(dns, 'lookup').mockImplementation((async (name: string, options: object) => {
      if (name !== host) return await real(name, options)
      await delay()

      return [{ address: '127.0.0.1', family: 4 }]
    }) as unknown as typeof dns.lookup)

    restoreLookup = () => {
      spy.mockRestore()
    }
  }

  async function check(url: string, value = SECRET) {
    const { id } = await create({
      ...valid,
      url,
      headers: [{ name: 'Authorization', value }],
    })
    const res = await call('POST', `/${id}/test`)
    const raw = await bodyOf(res)

    expect(raw).not.toContain('s3cret')
    expect(raw).not.toContain('wrong-token')

    return { status: res.status, body: JSON.parse(raw) as unknown }
  }

  test('passes when the stored headers can read the tool list', async () => {
    expect(await check(fakeUrl('/mcp'))).toEqual({ status: 200, body: { ok: true } })
  })

  test('reports rejected headers without anything the server sent back', async () => {
    expect((await check(fakeUrl('/mcp'), 'Bearer wrong-token')).body).toEqual({
      ok: false,
      reason: 'rejected',
      status: 401,
      offersSignIn: false,
    })
  })

  test('says when the server that rejected the headers also offers browser sign-in', async () => {
    offersSignIn = true

    expect((await check(fakeUrl('/mcp'), 'Bearer wrong-token')).body).toMatchObject({
      offersSignIn: true,
    })
  })

  test('answers that the headers were rejected while sign-in discovery hangs', async () => {
    hangDiscovery = true
    connectionCheckLimits.signInProbeMs = 200

    expect((await check(fakeUrl('/mcp'), 'Bearer wrong-token')).body).toEqual({
      ok: false,
      reason: 'rejected',
      status: 401,
      offersSignIn: false,
    })
  })

  test('gives up on a tool list that outlasts the whole check', async () => {
    // Every request answers in time on its own, and together they do not.
    connectionCheckLimits.toolListMs = 600

    expect((await check(fakeUrl('/slow'))).body).toEqual({ ok: false, reason: 'timeout' })
  })

  test('answers that the headers were rejected while the authorization server does not resolve', async () => {
    authorizationServer = `http://auth.localhost:${String(fake.port)}`
    delayLookup('auth.localhost', () => new Promise<never>(() => {}))
    connectionCheckLimits.signInProbeMs = 200

    expect((await check(fakeUrl('/mcp'), 'Bearer wrong-token')).body).toEqual({
      ok: false,
      reason: 'rejected',
      status: 401,
      offersSignIn: false,
    })
  })

  test('starts no further lookup once sign-in discovery has run out of time', async () => {
    authorizationServer = `http://auth.localhost:${String(fake.port)}`
    let lookups = 0

    delayLookup('auth.localhost', () => {
      lookups += 1

      return Bun.sleep(300)
    })
    connectionCheckLimits.signInProbeMs = 100

    await check(fakeUrl('/mcp'), 'Bearer wrong-token')
    await Bun.sleep(500)
    expect(lookups).toBe(1)
  })

  test('sends nothing more once it has given up on a tool list', async () => {
    connectionCheckLimits.toolListMs = 350

    expect((await check(fakeUrl('/endless'))).body).toEqual({ ok: false, reason: 'timeout' })
    // The request in flight at the deadline may not have reached the fake server yet.
    await Bun.sleep(200)
    const sent = authenticated

    await Bun.sleep(500)
    expect(authenticated).toBe(sent)
  })

  test('never sends the headers to a server that resolves after the check gave up', async () => {
    delayLookup('mcp.localhost', () => Bun.sleep(300))
    connectionCheckLimits.toolListMs = 100

    expect((await check(`http://mcp.localhost:${String(fake.port)}/mcp`)).body).toEqual({
      ok: false,
      reason: 'timeout',
    })
    await Bun.sleep(500)
    expect(authenticated).toBe(0)
  })

  test.each([200, 500])('calls an HTTP %d body that stalls a timeout', async (status) => {
    // Shortens only the limit each tool list request has of its own.
    const real = AbortSignal.timeout.bind(AbortSignal)
    const spy = spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
      real(ms === 8_000 ? 200 : ms),
    )

    try {
      expect((await check(fakeUrl(`/stalled-${String(status)}`))).body).toEqual({
        ok: false,
        reason: 'timeout',
      })
    } finally {
      spy.mockRestore()
    }
  })

  test('does not suggest browser sign-in where this deployment cannot offer it', async () => {
    offersSignIn = true
    agent.publicBackendUrl = 'http://localhost:8787'

    expect((await check(fakeUrl('/mcp'), 'Bearer wrong-token')).body).toMatchObject({
      offersSignIn: false,
    })
  })

  test.each([
    ['/forbidden', { ok: false, reason: 'rejected', status: 403 }],
    ['/missing', { ok: false, reason: 'http', status: 404 }],
    ['/html', { ok: false, reason: 'invalid_response' }],
  ])('classifies the answer of %s', async (path, body) => {
    expect((await check(fakeUrl(path))).body).toEqual(body)
  })

  test('reports a server nothing listens on as unreachable', async () => {
    const closed = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
    const url = `http://127.0.0.1:${String(closed.port)}/mcp`

    await closed.stop(true)

    expect((await check(url)).body).toEqual({ ok: false, reason: 'unreachable' })
  })

  test('applies the outbound URL checks to the saved address', async () => {
    const { id } = await create()

    stored().url = 'https://192.168.1.9/mcp'
    config.byos.outbound.allowPrivateHosts = false

    expect(await (await call('POST', `/${id}/test`)).json()).toEqual({
      ok: false,
      reason: 'blocked',
    })
  })

  test('is for administrators and static-header servers only', async () => {
    const headers = await create()
    const oauth = await create({
      name: 'SignIn',
      url: 'https://oauth.example.com/mcp',
      authType: 'oauth',
    })

    expect((await call('POST', `/${oauth.id}/test`)).status).toBe(400)
    role = 'EDITOR'
    expect((await call('POST', `/${headers.id}/test`)).status).toBe(403)
  })
})
