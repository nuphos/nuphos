import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { inTokenTeamScope } from '@/lib/identity/token-team-scope'
import { mcpResourceUrl } from '@/lib/oauth/metadata'
import { hashToken, signAccessToken } from '@/lib/oauth/tokens'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { FakeCoordinationStore } from '@/lib/test/fake-coordination-store'
import { responseCompression } from '@/middleware/compression'

const USER = { id: '507f1f77bcf86cd799439011', email: 'ada@example.com', name: 'Ada' }
const BOT = 'nup_bot-token'
const PERSONAL = 'nup_personal-token'
const BOUND = 'nup_bound-token'
const store = new FakeCoordinationStore()
let teamsGate: Promise<void> | undefined

useDb({ db: () => ({ collection: store.collection }) })
useIdentity({
  getTeamMembership: async () => ({ role: 'MEMBER' }) as never,
  getNuphosUserForCredential: async (id) => (id === USER.id ? USER : null) as never,
  // The real list drops teams outside an agent token's scope the same way.
  getMyTeams: async () => {
    await teamsGate

    return [
      { id: 't1', name: 'One' },
      { id: 't2', name: 'Two' },
    ].filter((team) => inTokenTeamScope(team.id)) as never
  },
})

const { createMcpRoutes, mcp } = await import('./mcp')

const listTeams = (token: string) =>
  mcp.request('/', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'nuphos_list_teams', arguments: {} },
    }),
  })

const teamIds = async (response: Response) => {
  const { result } = (await response.json()) as {
    result: { structuredContent: { teams: { team_id: string }[] } }
  }

  return result.structuredContent.teams.map((team) => team.team_id)
}

beforeEach(() => {
  teamsGate = undefined
  store.rows = {
    cli_tokens: [
      {
        _id: new ObjectId(),
        secretHash: hashToken(BOT),
        kind: 'agent',
        userId: USER.id,
        teamId: 't1',
        name: 'Deploy Bot',
        createdAt: new Date(),
      },
      {
        _id: new ObjectId(),
        secretHash: hashToken(BOUND),
        kind: 'agent',
        userId: USER.id,
        teamId: 't1',
        botSessionId: 'bot-a',
        name: 'Script',
        createdAt: new Date(),
      },
      {
        _id: new ObjectId(),
        secretHash: hashToken(PERSONAL),
        kind: 'personal',
        userId: USER.id,
        name: 'laptop',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    ],
  }
})

test("a Bot's agent token signs in to /mcp and reaches its own team only", async () => {
  const response = await listTeams(BOT)

  expect(response.status).toBe(200)
  expect(await teamIds(response)).toEqual(['t1'])
})

test("a token bound to one Bot reaches its Bot's tools, and only while that Bot is live", async () => {
  store.rows.agent_conversations = [
    { sessionId: 'bot-a', userId: USER.id, teamId: 't1', avatar: 'x' },
  ]
  expect(await teamIds(await listTeams(BOUND))).toEqual(['t1'])

  store.rows.agent_conversations = [
    { sessionId: 'bot-a', userId: USER.id, teamId: 't1', avatar: 'x', archivedAt: new Date() },
  ]
  const response = await listTeams(BOUND)

  expect(response.status).toBe(403)
  expect(((await response.json()) as { error: string }).error).toBe('bot_unavailable')
})

test('a token bound to one Bot is refused tools that would widen it', async () => {
  store.rows.agent_conversations = [
    { sessionId: 'bot-a', userId: USER.id, teamId: 't1', avatar: 'x' },
  ]
  const response = await mcp.request('/', {
    method: 'POST',
    headers: { Authorization: `Bearer ${BOUND}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'nuphos_update_credentials', arguments: {} },
    }),
  })
  const { result } = (await response.json()) as {
    result: { isError: boolean; content: { text: string }[] }
  }

  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toBe('Unknown tool: nuphos_update_credentials')
})

test('a token bound to one Bot cannot subscribe to a session outside its Bot', async () => {
  store.rows.agent_conversations = [
    { sessionId: 'bot-a', userId: USER.id, teamId: 't1', avatar: 'x' },
    { sessionId: 'other', userId: USER.id, teamId: 't1', messageCount: 1 },
  ]
  const response = await mcp.request('/?session_id=other', {
    headers: { Authorization: `Bearer ${BOUND}` },
  })

  expect(response.status).toBe(404)
  expect(((await response.json()) as { error: { message: string } }).error.message).toBe(
    'Session not found.',
  )
})

test('a personal CLI token acts as its person', async () => {
  expect(await teamIds(await listTeams(PERSONAL))).toEqual(['t1', 't2'])
})

test('an OAuth access token acts as its person only while the account stands', async () => {
  const accessToken = (userId: string) =>
    signAccessToken({
      userId,
      clientId: 'mcp_client',
      grantId: 'grant-1',
      resource: mcpResourceUrl(config.auth.publicBaseUrl),
      issuer: config.auth.publicBaseUrl,
      approvedAt: new Date(),
      ttlSec: 60,
    })

  store.rows.mcp_oauth_connections = [
    { _id: `${USER.id}:mcp_client`, grantId: 'grant-1', endedAt: null, lastUsedAt: new Date() },
  ]
  expect(await teamIds(await listTeams(accessToken(USER.id)))).toEqual(['t1', 't2'])

  // Deleted, or signed out everywhere since the token was issued.
  const response = await listTeams(accessToken('507f1f77bcf86cd799439012'))

  expect(response.status).toBe(401)
  expect(response.headers.get('WWW-Authenticate')).toContain('error="invalid_token"')
})

test('an unknown or revoked CLI token gets the OAuth challenge', async () => {
  store.rows.cli_tokens = []
  const response = await listTeams(BOT)

  expect(response.status).toBe(401)
  expect(response.headers.get('WWW-Authenticate')).toContain('error="invalid_token"')
})

test('a slow POST /mcp call streams keep-alive whitespace before its JSON even with gzip requested', async () => {
  let release!: () => void

  teamsGate = new Promise<void>((resolve) => {
    release = resolve
  })
  const app = new Hono().use('*', responseCompression()).route('/mcp', createMcpRoutes(20))

  try {
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${BOT}`,
        'Content-Type': 'application/json',
        'Accept-Encoding': 'gzip',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'nuphos_list_teams', arguments: {} },
      }),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('content-encoding')).toBeNull()
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('cache-control')).toContain('no-transform')

    const reader = response.body!.getReader()
    const first = await reader.read()

    expect(new TextDecoder().decode(first.value)).toBe(' ')
    release()

    let text = new TextDecoder().decode(first.value)

    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      text += new TextDecoder().decode(chunk.value)
    const parsed = JSON.parse(text) as {
      result: { structuredContent: { teams: { team_id: string }[] } }
    }

    expect(parsed.result.structuredContent.teams.map((team) => team.team_id)).toEqual(['t1'])
  } finally {
    release()
  }
})
