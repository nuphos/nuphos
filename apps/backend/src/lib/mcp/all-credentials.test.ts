import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { encryptCustomMcpSecret } from '@/lib/byos/secrets'
import { errorHandler } from '@/lib/errors'
import { options } from '@/lib/test/credential-options-fixture'
import { real, useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useDb } from '@/lib/test/doubles/db'
import { useHeldAccounts } from '@/lib/test/doubles/held-accounts'
import { useIdentity } from '@/lib/test/doubles/identity'

import { createTeamMcpProxyHandler } from './proxy'
import { selectedConversationMcpServers } from './session-servers'

import type { TeamMcpServer } from './team-servers'
import type { NuphosTeamRole } from '@/lib/identity'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'b'.repeat(64)

const SECRET = 'Bearer all-credentials-secret'

type Doc = Record<string, unknown>
const tables = new Map<string, Doc[]>()

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, want]) => {
    if (key === '$or') return (want as Doc[]).some((one) => matches(doc, one))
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
useHeldAccounts({ handOut: async (_sessionId, given) => given })

// The roles in team-1, which a test may change; the admin-only filter itself is the real one.
const roles = new Map<string, NuphosTeamRole>()

useIdentity({
  getTeamMembership: async (userId) => {
    const role = roles.get(userId)

    return role ? { role, team: {} } : null
  },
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

// One server ticked by hand, as it was stored when the owner was an Admin.
function ticked(sessionId: string, userId: string, id = server._id): Doc {
  return {
    ...conversation(sessionId, userId),
    credentialAccess: { mcpServerIds: [id.toHexString()] },
  }
}

async function proxyRequest(
  userId: string,
  sessionId: string,
  { owner = userId, id = server._id }: { owner?: string; id?: ObjectId } = {},
) {
  let dialed = false
  const app = new Hono()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId' as never, 'team-1')
    c.set('userId' as never, userId)
    c.set('agent' as never, { userId, sessionId, conversationOwnerUserId: owner })
    await next()
  })
  app.post(
    '/mcp-servers/:serverId',
    createTeamMcpProxyHandler({
      fetch: async () => {
        dialed = true

        return new Response('{}', { headers: { 'content-type': 'application/json' } })
      },
      resolveOAuthToken: async () => ({
        status: 'connected',
        token: 'member-token',
        account: 'acct',
      }),
    }),
  )

  const res = await app.request(`/mcp-servers/${id.toHexString()}`, {
    method: 'POST',
    body: '{}',
  })

  const { error } = (await res.json()) as { error?: { code: string; message: string } }

  return { status: res.status, dialed, code: error?.code, message: error?.message }
}

beforeEach(() => {
  tables.clear()
  tables.set('team_mcp_servers', [server])
  roles.clear()
  roles.set('admin', 'ADMINISTRATOR').set('other-admin', 'ADMINISTRATOR')
  roles.set('member', 'EDITOR').set('viewer', 'VIEWER')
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
      actorUserId: 'admin',
      agentRuntime: 'codex',
    })

    expect(loaded.servers.map((entry) => entry.name)).toEqual(['Homelab'])
  })

  test("an administrator's conversation on All may call the team's servers through the proxy", async () => {
    tables.set('agent_conversations', [conversation('admin-conv', 'admin')])

    expect(await proxyRequest('admin', 'admin-conv')).toMatchObject({ status: 200, dialed: true })
  })

  test("a non-administrator's conversation on All gets no MCP server", async () => {
    tables.set('agent_conversations', [conversation('member-conv', 'member')])

    const loaded = await selectedConversationMcpServers({
      conversationId: 'member-conv',
      teamId: 'team-1',
      actorUserId: 'member',
      agentRuntime: 'codex',
    })

    expect(loaded.servers).toEqual([])
    expect(JSON.stringify(loaded)).not.toContain(SECRET)
    expect(await proxyRequest('member', 'member-conv')).toMatchObject({
      status: 403,
      dialed: false,
    })
  })
})

const REFUSED = { status: 403, dialed: false, code: 'mcp_server_admin_required' }

async function load(sessionId: string, actorUserId: string) {
  return selectedConversationMcpServers({
    conversationId: sessionId,
    teamId: 'team-1',
    actorUserId,
    agentRuntime: 'codex',
  })
}

describe('a selected server with static headers needs Admins when it is used', () => {
  test('the owner stops using it once they are no longer an Admin', async () => {
    tables.set('agent_conversations', [ticked('conv', 'admin')])
    expect((await load('conv', 'admin')).servers.map((entry) => entry.name)).toEqual(['Homelab'])
    expect(await proxyRequest('admin', 'conv')).toMatchObject({ status: 200, dialed: true })

    for (const role of ['EDITOR', 'VIEWER', undefined] as const) {
      if (role) roles.set('admin', role)
      else roles.delete('admin')
      const loaded = await load('conv', 'admin')
      const refused = await proxyRequest('admin', 'conv')

      expect(loaded.servers).toEqual([])
      expect(loaded.notices).toEqual([expect.stringContaining('must both be team Admins')])
      expect(refused).toMatchObject(REFUSED)
      expect(refused.message).toContain('Homelab cannot be used here: it uses static headers')
      expect(JSON.stringify([loaded, refused])).not.toContain(SECRET)
    }

    roles.set('admin', 'ADMINISTRATOR')
    expect(await proxyRequest('admin', 'conv')).toMatchObject({ status: 200, dialed: true })
  })

  test("a Task below a Bot follows the Bot owner's current role", async () => {
    tables.set('agent_conversations', [
      { ...ticked('bot', 'admin'), kind: 'chat' },
      { ...conversation('task', 'admin'), parentSessionId: 'bot', credentialAccess: {} },
    ])
    expect((await load('task', 'admin')).servers).toHaveLength(1)
    roles.set('admin', 'EDITOR')
    expect((await load('task', 'admin')).servers).toEqual([])
    expect(await proxyRequest('admin', 'task')).toMatchObject(REFUSED)
  })

  test("another member's turn needs both the sender and the owner to be Admins", async () => {
    // A Slack or Discord channel turn acts with what its sender may use.
    const channel = (sessionId: string, owner: string) => ({
      ...ticked(sessionId, owner),
      metadata: { source: 'slack.agent' },
    })

    tables.set('agent_conversations', [channel('admins', 'admin'), channel('members', 'member')])

    expect((await load('admins', 'other-admin')).servers).toHaveLength(1)
    expect(await proxyRequest('other-admin', 'admins', { owner: 'admin' })).toMatchObject({
      status: 200,
      dialed: true,
    })
    expect((await load('members', 'admin')).servers).toEqual([])
    expect(await proxyRequest('admin', 'members', { owner: 'member' })).toMatchObject(REFUSED)
    for (const sender of ['member', 'viewer']) {
      expect((await load('admins', sender)).servers).toEqual([])
      expect(await proxyRequest(sender, 'admins', { owner: 'admin' })).toMatchObject({
        status: 403,
        dialed: false,
      })
    }
  })

  test('a browser sign-in server keeps working for every role', async () => {
    const oauth: TeamMcpServer = { ...server, _id: new ObjectId(), authType: 'oauth', headers: [] }

    tables.set('team_mcp_servers', [server, oauth])
    for (const userId of ['admin', 'member', 'viewer']) {
      tables.set('agent_conversations', [ticked('conv', userId, oauth._id)])
      expect(await proxyRequest(userId, 'conv', { id: oauth._id })).toMatchObject({
        status: 200,
        dialed: true,
      })
    }
  })
})
