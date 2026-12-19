import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { encryptCustomMcpSecret } from '@/lib/byos/secrets'
import { errorHandler } from '@/lib/errors'
import { options } from '@/lib/test/credential-options-fixture'
import { real, useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { createTeamMcpProxyHandler } from './proxy'
import { selectedConversationMcpServers } from './session-servers'

import type { TeamMcpServer } from './team-servers'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'b'.repeat(64)

const SECRET = 'Bearer all-credentials-secret'

type Doc = Record<string, unknown>
const tables = new Map<string, Doc[]>()

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, want]) => {
    if (key === '$nor') return !(want as Doc[]).some((one) => matches(doc, one))
    const value = doc[key]

    if (want && typeof want === 'object' && !(want instanceof ObjectId)) {
      if ('$in' in want)
        return (want.$in as unknown[]).some((item) => String(item) === String(value))
      if ('$ne' in want) return value !== want.$ne
      if ('$type' in want) return typeof value === want.$type
      if ('$exists' in want) return (value !== undefined) === want.$exists
    }

    return String(value) === String(want)
  })
}

useDb({
  db: () => ({
    collection: (name: string) => {
      const rows = () => tables.get(name) ?? []
      const list = (filter: Doc) => async () => rows().filter((doc) => matches(doc, filter))

      return {
        findOne: async (filter: Doc) => rows().find((doc) => matches(doc, filter)) ?? null,
        find: (filter: Doc) => ({ sort: () => ({ toArray: list(filter) }), toArray: list(filter) }),
      }
    },
  }),
})
// Only `admin` administers team-1; the admin-only filter itself is the real one.
useIdentity({
  getTeamMembership: async (userId) => ({
    role: userId === 'admin' ? 'ADMINISTRATOR' : 'EDITOR',
    team: {},
  }),
})
useCredentialOptions({
  getAgentCredentialOptions: async (teamId, userId) => ({
    ...options,
    mcpServers: await real.resolveMcpServerOptions(teamId, userId),
  }),
})

const server: TeamMcpServer = {
  _id: new ObjectId(),
  teamId: 'team-1',
  name: 'Homelab',
  url: 'https://1.1.1.1/mcp',
  headers: [{ name: 'Authorization', value: encryptCustomMcpSecret(SECRET) }],
  createdBy: 'admin',
  createdAt: new Date(0),
  updatedAt: new Date(0),
}
const allowPrivateHosts = config.byos.outbound.allowPrivateHosts

// "All" as Desktop stores it: the flag, with no MCP server ticked by hand.
function conversation(sessionId: string, userId: string): Doc {
  return {
    sessionId,
    userId,
    teamId: 'team-1',
    agentRuntime: 'codex',
    credentialAccess: { allCredentials: true, awsRoleIds: ['role-1'], mcpServerIds: [] },
  }
}

async function proxyRequest(userId: string, sessionId: string) {
  let dialed = false
  const app = new Hono()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId' as never, 'team-1')
    c.set('userId' as never, userId)
    c.set('agent' as never, { userId, sessionId })
    await next()
  })
  app.post(
    '/mcp-servers/:serverId',
    createTeamMcpProxyHandler({
      fetch: async () => {
        dialed = true

        return new Response('{}', { headers: { 'content-type': 'application/json' } })
      },
    }),
  )

  const res = await app.request(`/mcp-servers/${server._id.toHexString()}`, {
    method: 'POST',
    body: '{}',
  })

  return { status: res.status, dialed }
}

beforeEach(() => {
  tables.clear()
  tables.set('team_mcp_servers', [server])
  config.byos.outbound.allowPrivateHosts = false
})

afterAll(() => {
  config.byos.outbound.allowPrivateHosts = allowPrivateHosts
})

describe('"All credentials" and custom MCP servers', () => {
  test("an administrator's conversation on All loads the team's servers", async () => {
    tables.set('agent_conversations', [conversation('admin-conv', 'admin')])

    const loaded = await selectedConversationMcpServers({
      conversationId: 'admin-conv',
      teamId: 'team-1',
      actorUserId: 'admin-1',
      agentRuntime: 'codex',
    })

    expect(loaded.servers.map((entry) => entry.name)).toEqual(['Homelab'])
  })

  test("an administrator's conversation on All may call the team's servers through the proxy", async () => {
    tables.set('agent_conversations', [conversation('admin-conv', 'admin')])

    expect(await proxyRequest('admin', 'admin-conv')).toEqual({ status: 200, dialed: true })
  })

  test("a non-administrator's conversation on All gets no MCP server", async () => {
    tables.set('agent_conversations', [conversation('member-conv', 'member')])

    const loaded = await selectedConversationMcpServers({
      conversationId: 'member-conv',
      teamId: 'team-1',
      actorUserId: 'member-1',
      agentRuntime: 'codex',
    })

    expect(loaded.servers).toEqual([])
    expect(JSON.stringify(loaded)).not.toContain(SECRET)
    expect(await proxyRequest('member', 'member-conv')).toEqual({ status: 403, dialed: false })
  })
})
