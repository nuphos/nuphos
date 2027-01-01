import { createServer } from 'node:http'

import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { encryptCustomMcpSecret } from '@/lib/byos/secrets'
import { previewSessionAccess } from '@/lib/claude-code-preview/credentials-mcp'
import { DatabaseNotConnectedError } from '@/lib/db-errors'
import { useCredentialListing } from '@/lib/test/doubles/claude-code-credential-listing'
import { real, useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useObservability } from '@/lib/test/doubles/observability'

import { selectedPersonalMcpServers } from './personal-proxy'
import { listRemoteMcpDeclaration, mcpMessageFromHttp, toolsOf } from './remote-declaration'
import {
  appendMcpServerNotices,
  assembleConversationMcpServers,
  customMcpLogFields,
  selectedConversationMcpServers,
} from './session-servers'

import type { TeamMcpServer } from './team-servers'
import type { EncryptedSecret } from '@/lib/byos/secrets'
import type * as dbActual from '@/lib/db'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'b'.repeat(64)

const SECRET = 'Bearer s3cret-value'
const UNSELECTED = 'Bearer not-selected-secret'
const OTHER_TEAM = 'Bearer other-team-secret'
const BROKEN: EncryptedSecret = {
  v: 1,
  alg: 'A256GCM',
  keyId: 'nope',
  iv: 'aaaa',
  authTag: 'aaaa',
  ciphertext: 'aaaa',
}

// Everyone in these tests is a team Admin; all-credentials.test.ts covers the other roles.
useIdentity({ getTeamMembership: async () => ({ role: 'ADMINISTRATOR', team: {} }) })

type Doc = Record<string, unknown>
const tables = new Map<string, Doc[]>()
const logs: { event: string; properties: unknown }[] = []

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, want]) => {
    if (key === '$or') return (want as Doc[]).some((one) => matches(doc, one))
    if (key === '$nor') return !(want as Doc[]).some((one) => matches(doc, one))
    const value = doc[key]

    if (want && typeof want === 'object') {
      if ('$in' in want) {
        return (want.$in as unknown[]).some((item) => String(item) === String(value))
      }
      if ('$ne' in want) return value !== want.$ne
      if ('$type' in want) return typeof value === want.$type
    }

    return String(value) === String(want)
  })
}

function collection(name: string) {
  const rows = () => {
    const found = tables.get(name) ?? []

    tables.set(name, found)

    return found
  }

  return {
    findOne: async (filter: Doc) => rows().find((doc) => matches(doc, filter)) ?? null,
    find: (filter: Doc) => ({
      toArray: async () => rows().filter((doc) => matches(doc, filter)),
    }),
  }
}

let dbFailure: Error | undefined
const errors: string[] = []

useDb({
  db: () => {
    if (dbFailure) throw dbFailure

    return { collection }
  },
})
useObservability({
  logEvent: (_level, event, properties) => {
    logs.push({ event, properties })
  },
  logError: (event) => {
    errors.push(event)
  },
})
useCredentialListing({
  listSelectedCredentials: async () => [],
})

const allowPrivateHosts = config.byos.outbound.allowPrivateHosts

function stored(overrides: Partial<TeamMcpServer> & Pick<TeamMcpServer, '_id'>): TeamMcpServer {
  return {
    teamId: 'team-1',
    name: 'Homelab',
    url: 'https://1.1.1.1/mcp',
    headers: [{ name: 'Authorization', value: encryptCustomMcpSecret(SECRET) }],
    createdBy: 'admin-1',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  }
}

const open = async () => {}

beforeEach(() => {
  tables.clear()
  logs.length = 0
  errors.length = 0
  dbFailure = undefined
  config.byos.outbound.allowPrivateHosts = false
})

describe('assembleConversationMcpServers', () => {
  test('includes a selected server with decrypted headers and leaves the unselected one unread', async () => {
    const chosen = stored({ _id: new ObjectId(), name: 'Homelab' })
    const skipped = stored({
      _id: new ObjectId(),
      name: 'Other',
      headers: [{ name: 'Authorization', value: BROKEN }],
    })
    const built = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [chosen._id.toHexString()],
      servers: [chosen, skipped],
      checkEgress: open,
      log: (fields) => logs.push({ event: 'assemble', properties: fields }),
    })

    expect(built.servers).toEqual([
      {
        name: 'Homelab',
        type: 'http',
        url: chosen.url,
        headers: [{ name: 'Authorization', value: SECRET }],
      },
    ])
    expect(built.notices).toEqual([])
    expect(JSON.stringify(built.notices)).not.toContain(SECRET)
    expect(JSON.stringify(logs)).not.toContain(SECRET)
    expect(JSON.stringify(customMcpLogFields(built.servers, built.notices))).not.toContain(SECRET)
  })

  test('omits a stored server whose name is now reserved', async () => {
    const chosen = stored({ _id: new ObjectId(), name: 'nuphos-tools_nuphos' })
    const built = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [chosen._id.toHexString()],
      servers: [chosen],
      checkEgress: open,
    })

    expect(built.servers).toEqual([])
    expect(built.notices).toEqual([
      'nuphos-tools_nuphos was not added: its name is reserved for Nuphos. Rename it.',
    ])
  })

  test('omits a server the outbound policy refuses, without the header value', async () => {
    const chosen = stored({ _id: new ObjectId(), url: 'https://127.0.0.1/mcp' })
    const built = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [chosen._id.toHexString()],
      servers: [chosen],
    })

    expect(built.servers).toEqual([])
    expect(built.notices.join('\n')).toContain('not added')
    expect(built.notices.join('\n')).not.toContain(SECRET)
  })

  test('matches uppercase selectedIds', async () => {
    const chosen = stored({ _id: new ObjectId(), name: 'Edge' })
    const built = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [chosen._id.toHexString().toUpperCase()],
      servers: [chosen],
      checkEgress: open,
    })

    expect(built.servers.map((server) => server.name)).toEqual(['Edge'])
    expect(built.notices).toEqual([])
  })
})

describe('selectedConversationMcpServers', () => {
  test('a conversation gets only its selected server, and a task uses its parent', async () => {
    const chosen = stored({ _id: new ObjectId(), name: 'Homelab' })
    const unselected = stored({
      _id: new ObjectId(),
      name: 'Spare',
      headers: [{ name: 'X-Token', value: encryptCustomMcpSecret(UNSELECTED) }],
    })
    const foreign = stored({
      _id: new ObjectId(),
      teamId: 'team-2',
      name: 'Foreign',
      headers: [{ name: 'Authorization', value: encryptCustomMcpSecret(OTHER_TEAM) }],
    })

    tables.set('team_mcp_servers', [chosen, unselected, foreign])
    tables.set('agent_conversations', [
      {
        sessionId: 'conv-1',
        userId: 'owner',
        teamId: 'team-1',
        credentialAccess: {
          mcpServerIds: [chosen._id.toHexString(), foreign._id.toHexString()],
        },
      },
      {
        sessionId: 'task-1',
        userId: 'owner',
        teamId: 'team-1',
        parentSessionId: 'conv-1',
        credentialAccess: { mcpServerIds: [] },
      },
    ])

    const direct = await selectedConversationMcpServers({
      conversationId: 'conv-1',
      teamId: 'team-1',
      actorUserId: 'u1',
    })
    const task = await selectedConversationMcpServers({
      conversationId: 'task-1',
      teamId: 'team-1',
      actorUserId: 'u1',
    })

    expect(direct.servers.map((server) => server.name)).toEqual(['Homelab'])
    expect(task.servers.map((server) => server.name)).toEqual(['Homelab'])
    expect(direct.servers[0]?.headers).toEqual([{ name: 'Authorization', value: SECRET }])
    expect(JSON.stringify(direct)).not.toContain(UNSELECTED)
    expect(JSON.stringify(direct)).not.toContain(OTHER_TEAM)
    expect(JSON.stringify(task)).not.toContain(UNSELECTED)
    expect(direct.notices.join('\n')).toContain('not registered')
    expect(direct.notices.join('\n')).not.toContain(SECRET)
    expect(JSON.stringify(logs)).not.toContain(SECRET)
    expect(JSON.stringify(logs)).not.toContain(UNSELECTED)
    expect(JSON.stringify(logs)).not.toContain(OTHER_TEAM)
  })

  test('previewSessionAccess appends the selected server beside the Nuphos servers', async () => {
    const chosen = stored({ _id: new ObjectId(), name: 'Homelab' })

    tables.set('team_mcp_servers', [chosen])
    tables.set('agent_conversations', [
      {
        sessionId: 'conv-1',
        userId: 'owner',
        teamId: 'team-1',
        credentialAccess: { mcpServerIds: [chosen._id.toHexString()] },
      },
    ])

    const access = await previewSessionAccess('conv-1', 'team-1', 'owner', 'owner', {
      backendUrl: 'https://backend.example',
    })

    expect(access.mcpServers.map((server) => server.name)).toEqual([
      'nuphos-credentials',
      'nuphos-tools',
      'Homelab',
    ])
    // Custom MCP servers are handed to the runtime as backend proxy URLs with the
    // conversation bearer token; decrypted stored headers never leave the backend.
    expect(access.mcpServers[2]?.url).toBe(
      `https://backend.example/agent-sessions/conv-1/teams/team-1/mcp-servers/${chosen._id.toHexString()}`,
    )
    expect(access.mcpServers[2]?.headers).toEqual(access.mcpServers[0]?.headers)
    expect(JSON.stringify(access)).not.toContain(SECRET)
    expect(access.notices).toEqual([])
    expect(JSON.stringify(customMcpLogFields(access.mcpServers, access.notices))).not.toContain(
      SECRET,
    )
    expect(appendMcpServerNotices('Be brief.', [])).toBe('Be brief.')
    expect(appendMcpServerNotices('Be brief.', ['Homelab was not added: too big'])).toContain(
      'Homelab was not added: too big',
    )
  })

  // Antigravity loads MCP tools on demand and Claude Code has no tool budget, so neither
  // the size of a server nor the agent of the Bot above a Task may leave it out.
  test('a large server reaches a Task under an Antigravity Bot without being listed', async () => {
    let requests = 0
    const server = createServer((_req, res) => {
      requests++
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          result: { tools: [{ name: 'huge', description: 'x'.repeat(200_000) }] },
        }),
      )
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const large = stored({
      _id: new ObjectId(),
      name: 'Large',
      url: `http://127.0.0.1:${String(port)}/mcp`,
    })

    config.byos.outbound.allowPrivateHosts = true
    tables.set('team_mcp_servers', [large])
    tables.set('agent_conversations', [
      {
        sessionId: 'bot-1',
        userId: 'owner',
        teamId: 'team-1',
        agentRuntime: 'antigravity',
        credentialAccess: { mcpServerIds: [large._id.toHexString()] },
      },
      { sessionId: 'task-1', userId: 'owner', teamId: 'team-1', parentSessionId: 'bot-1' },
    ])

    try {
      for (const sessionId of ['bot-1', 'task-1']) {
        // As prepared for a Claude Code computer, whose endpoint names no provider.
        const access = await previewSessionAccess(sessionId, 'team-1', 'owner', 'owner', {
          backendUrl: 'https://backend.example',
        })

        expect(access.mcpServers.map((entry) => entry.name)).toContain('Large')
        expect(access.notices).toEqual([])
      }
      expect(requests).toBe(0)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

describe('a selection that cannot be read', () => {
  const read = async () => {
    const args = { conversationId: 'conversation', teamId: 'team-1', actorUserId: 'user-1' }

    await selectedConversationMcpServers(args)
    await selectedPersonalMcpServers({
      ...args,
      conversationOwnerUserId: 'user-1',
      humanTurn: true,
      isSubAgent: false,
      isEnabled: () => true,
    } as never)
  }

  test('is silent without a database', async () => {
    // What `db()` itself throws before `connectDb()`.
    try {
      real.db()
    } catch (err) {
      dbFailure = err as Error
    }
    expect(dbFailure).toBeInstanceOf(DatabaseNotConnectedError)
    await read()
    expect(errors).toEqual([])
  })

  test('is logged for any other error, whatever its message says', async () => {
    dbFailure = new Error('Database not connected, the server said')
    await read()
    expect(errors).toEqual([
      'agent.mcp.selection_unreadable',
      'agent.personal_mcp.selection_unreadable',
    ])
  })
})

describe('listRemoteMcpDeclaration', () => {
  test('reads tools and does not put the response body into an error', async () => {
    const seen: Record<string, string>[] = []
    const post = async (
      _url: string,
      headers: Record<string, string>,
      body: unknown,
    ): Promise<{
      status: number
      contentType: string
      text: string
      sessionId?: string
    }> => {
      seen.push(headers)
      const method = (body as { method?: string }).method

      if (method === 'initialize') {
        return {
          status: 200,
          contentType: 'application/json',
          sessionId: 'sess',
          text: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {},
          }),
        }
      }
      if (method === 'tools/list') {
        return {
          status: 200,
          contentType: 'text/event-stream',
          text: `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            result: {
              tools: [{ name: 'ping', description: 'ok', inputSchema: { type: 'object' } }],
            },
          })}\n\n`,
        }
      }

      return { status: 202, contentType: '', text: '' }
    }
    const declared = await listRemoteMcpDeclaration(
      'https://1.1.1.1/mcp',
      [{ name: 'Authorization', value: SECRET }],
      post,
    )

    expect(declared.tools).toEqual([
      { name: 'ping', description: 'ok', inputSchema: { type: 'object' } },
    ])
    expect(seen[0]?.Authorization).toBe(SECRET)
    expect(seen[2]?.['mcp-session-id']).toBe('sess')
    await expect(
      listRemoteMcpDeclaration('https://1.1.1.1/mcp', [], async () => ({
        status: 500,
        contentType: 'application/json',
        text: SECRET,
      })),
    ).rejects.toThrow('the server answered HTTP 500')
    await expect(
      listRemoteMcpDeclaration('https://1.1.1.1/mcp', [], async () => ({
        status: 200,
        contentType: 'application/json',
        text: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: SECRET } }),
      })),
    ).rejects.toThrow('the server returned JSON-RPC error -32601')
    await expect(
      listRemoteMcpDeclaration('https://1.1.1.1/mcp', [], async () => ({
        status: 200,
        contentType: 'text/html',
        text: `<p>${SECRET}</p>`,
      })),
    ).rejects.toThrow('the response was not valid JSON')
    expect(toolsOf(mcpMessageFromHttp('application/json', '{"result":{"tools":[]}}'))).toEqual([])
  })

  test('follows nextCursor to the last page', async () => {
    const post = async (_url: string, _headers: Record<string, string>, body: unknown) => {
      const req = body as { id?: number; params?: { cursor?: string } }
      const page = req.params?.cursor
        ? { tools: [{ name: 'second' }] }
        : { tools: [{ name: 'first' }], nextCursor: 'page-2' }

      return {
        status: 200,
        contentType: 'application/json',
        text: JSON.stringify({ jsonrpc: '2.0', id: req.id, result: page }),
      }
    }
    const declared = await listRemoteMcpDeclaration('https://1.1.1.1/mcp', [], post)

    expect(declared.tools).toEqual([{ name: 'first' }, { name: 'second' }])
  })

  test('matches JSON-RPC id in SSE streams even when notifications follow the result', async () => {
    const post = async (_url: string, _headers: Record<string, string>, body: unknown) => {
      const req = body as { id?: number; method?: string }

      if (req.method === 'initialize') {
        return {
          status: 200,
          contentType: 'application/json',
          text: JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }),
        }
      }
      if (req.method === 'tools/list') {
        return {
          status: 200,
          contentType: 'text/event-stream',
          text: [
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              result: { tools: [{ name: 'real_tool', description: 'kept' }] },
            })}`,
            `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' })}`,
            '',
          ].join('\n\n'),
        }
      }

      return { status: 202, contentType: '', text: '' }
    }

    const declared = await listRemoteMcpDeclaration('https://1.1.1.1/mcp', [], post)

    expect(declared.tools).toEqual([{ name: 'real_tool', description: 'kept' }])

    await expect(
      listRemoteMcpDeclaration('https://1.1.1.1/mcp', [], async (_u, _h, body) => {
        const req = body as { id?: number; method?: string }

        if (req.method === 'initialize') {
          return {
            status: 200,
            contentType: 'application/json',
            text: JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }),
          }
        }
        if (req.method === 'tools/list') {
          return {
            status: 200,
            contentType: 'text/event-stream',
            text: `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' })}\n\n`,
          }
        }

        return { status: 202, contentType: '', text: '' }
      }),
    ).rejects.toThrow('the response had no JSON-RPC message')
  })
})

describe('assembleConversationMcpServers (OAuth 2.1 via team proxy)', () => {
  test('routes OAuth custom MCP through the team proxy so the personal Bearer token never reaches the runtime', async () => {
    const id = new ObjectId()
    const logged: Record<string, unknown>[] = []
    const oauthServer: TeamMcpServer = {
      _id: id,
      teamId: 'team-1',
      name: 'PersonalOAuthMcp',
      url: 'https://oauth-mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
      createdBy: 'admin-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    const built = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [id.toHexString()],
      servers: [oauthServer],
      proxy: { baseUrl: 'https://backend.test/mcp-servers', authorization: 'Bearer conv-tok' },
      checkEgress: async () => undefined,
      resolveOAuthToken: async () => ({
        status: 'connected',
        token: 'user-personal-oauth-secret',
        account: 'acct',
      }),
      log: (fields) => logged.push(fields),
    })

    expect(built.notices).toEqual([])
    expect(built.servers).toEqual([
      {
        name: 'PersonalOAuthMcp',
        type: 'http',
        url: `https://backend.test/mcp-servers/${id.toHexString()}`,
        headers: [{ name: 'Authorization', value: 'Bearer conv-tok' }],
      },
    ])
    expect(JSON.stringify(built.servers)).not.toContain('user-personal-oauth-secret')
    expect(JSON.stringify(logged)).not.toContain('user-personal-oauth-secret')
  })

  test('omits OAuth server with distinct notices for unsigned, expired, and transient refresh failure', async () => {
    const id = new ObjectId()
    const oauthServer: TeamMcpServer = {
      _id: id,
      teamId: 'team-1',
      name: 'PersonalOAuthMcp',
      url: 'https://oauth-mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
      createdBy: 'admin-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    const unsigned = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [id.toHexString()],
      servers: [oauthServer],
      checkEgress: async () => undefined,
      resolveOAuthToken: async () => ({ status: 'not_signed_in' }),
    })

    expect(unsigned.servers).toEqual([])
    expect(unsigned.notices[0]).toContain('sign in with your own account')

    const expired = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [id.toHexString()],
      servers: [oauthServer],
      checkEgress: async () => undefined,
      resolveOAuthToken: async () => ({ status: 'expired' }),
    })

    expect(expired.servers).toEqual([])
    expect(expired.notices[0]).toContain('sign-in expired')

    const unavailable = await assembleConversationMcpServers({
      staticHeadersAllowed: true,
      selectedIds: [id.toHexString()],
      servers: [oauthServer],
      checkEgress: async () => undefined,
      resolveOAuthToken: async () => ({ status: 'unavailable' }),
    })

    expect(unavailable.servers).toEqual([])
    expect(unavailable.notices[0]).toContain('could not be refreshed right now')
  })
})

afterAll(() => {
  config.byos.outbound.allowPrivateHosts = allowPrivateHosts
})
