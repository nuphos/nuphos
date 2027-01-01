import '@/routes/agent'

import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'

import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { capabilities } from '@/lib/identity/encryption'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import * as teamEncryption from '@/lib/team-encryption'

import { botImportRoutes as agent } from './routes-bot-imports'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const caller = 'bbbbbbbbbbbbbbbbbbbbbbbb'
let member = true
let reads = 0
let writes = 0
let stored: Record<string, unknown> | null = null
let online = true
let encrypted = false
let defaultFails = false
let ownRuntimes = true
let teamAgent = false
const placed: string[] = []
// What the token is besides its person: a CLI token, or nothing for a sign-in.
let signedInAs: Record<string, unknown> = {}

useIdentity({
  authenticateToken: async () => ({ user: { id: caller }, ...signedInAs }),
  getTeamMembership: async (_user, team) => (team === teamId && member ? { role: 'MEMBER' } : null),
})
const team = spyOn(teamEncryption, 'teamCapabilities').mockImplementation(() =>
  Promise.resolve(capabilities(encrypted ? 'on' : undefined)),
)

useRuntimeCatalog({
  listRuntimeInstances: async () =>
    [
      { id: 'team-agent', provider: 'codex', status: 'active', kind: 'external' },
      {
        id: 'teammate-box',
        provider: 'codex',
        status: 'active',
        kind: 'local',
        local: { box: true, online: false, addedBy: { userId: 'someone-else' } },
      },
      {
        id: 'shared-mac',
        provider: 'codex',
        status: 'active',
        kind: 'local',
        local: { online: false, shared: true, ownerUserId: caller },
      },
      {
        id: 'paused-box',
        provider: 'codex',
        status: 'active',
        kind: 'local',
        local: { box: true, online: false, addedBy: { userId: caller } },
      },
    ].filter(
      (instance) =>
        (ownRuntimes || instance.id !== 'paused-box') &&
        (teamAgent || instance.id !== 'team-agent'),
    ),
  requireRuntimeInstance: async (_team, id) => {
    placed.push(id)

    return {
      id,
      provider: 'codex',
      status: 'active',
      kind: 'external',
      label: 'Fixture agent',
      ...(online ? {} : { local: { online: false } }),
    }
  },
})
useConversationChatRoute({
  resolveNewConversationRuntime: async () => {
    if (defaultFails) throw new Error('not set up')
    if (teamAgent) return { agentRuntime: 'codex' }

    return { agentRuntime: 'codex', runtimeId: 'default-box' }
  },
})
useDb({
  db: () => ({
    collection: () => ({
      findOne: async () => {
        reads++

        return stored
      },
      updateOne: async () => {
        writes++

        return { matchedCount: 0 }
      },
    }),
  }),
})
const app = new Hono().route('/agent', agent.mount())

app.onError(errorHandler)
afterAll(() => team.mockRestore())

beforeEach(() => {
  member = true
  online = true
  encrypted = false
  defaultFails = false
  ownRuntimes = true
  teamAgent = false
  placed.length = 0
  reads = 0
  writes = 0
  stored = null
  signedInAs = {}
})
const query = `?teamId=${teamId}&runtimeId=fixture&agentRuntime=codex`
const request = (path: string, body: string, type = 'application/json') =>
  app.request(`/agent/bot-imports/${path}${query}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture', 'content-type': type },
    body,
  })

test('a nonmember cannot upload data or claim a batch', async () => {
  member = false
  expect((await request('preview', 'not a ZIP', 'application/zip')).status).toBe(400)
  expect(reads).toBe(0)
  expect(writes).toBe(0)
})

test('an agent token cannot preview or apply an import, which stays its person’s', async () => {
  signedInAs = { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }
  const selection = JSON.stringify({ botKeys: [], chatKeys: [], enableSchedules: false })

  expect((await request('preview', 'not a ZIP', 'application/zip')).status).toBe(403)
  expect((await request('b1/apply', selection)).status).toBe(403)
  expect(reads).toBe(0)
  expect(writes).toBe(0)
})

test('invalid ZIP content is rejected before staging and errors do not echo the upload', async () => {
  const response = await request('preview', 'not a ZIP: synthetic private note', 'application/zip')

  expect(response.status).toBe(400)
  expect(await response.text()).not.toContain('synthetic private note')
  expect(reads).toBe(0)
  expect(writes).toBe(0)
})

test('an end-to-end encrypted team imports nothing', async () => {
  encrypted = true
  const selection = JSON.stringify({ botKeys: [], chatKeys: [], enableSchedules: false })

  for (const response of [
    await request('preview', 'not a ZIP', 'application/zip'),
    await request('some-batch/apply', selection),
  ]) {
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('team_end_to_end_encrypted')
  }
  expect(reads).toBe(0)
  expect(writes).toBe(0)
})

test('schedule activation without confirmation cannot read or modify a batch', async () => {
  const response = await request(
    'some-batch/apply',
    JSON.stringify({ botKeys: ['research'], chatKeys: [], enableSchedules: true }),
  )

  expect(response.status).toBe(400)
  expect(reads).toBe(0)
  expect(writes).toBe(0)
})

test('unknown principal, runtime or source selection fields are rejected', async () => {
  const response = await request(
    'some-batch/apply',
    JSON.stringify({ botKeys: [], chatKeys: [], enableSchedules: false, userId: 'another-person' }),
  )

  expect(response.status).toBe(400)
  expect(reads).toBe(0)
  expect(writes).toBe(0)
})

test.each(['fullAccess', 'permissionMode'])('an apply cannot ask for %s', async (field) => {
  const response = await request(
    'some-batch/apply',
    JSON.stringify({ botKeys: [], chatKeys: [], enableSchedules: false, [field]: true }),
  )

  expect(response.status).toBe(400)
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
    'invalid_request',
  )
  expect(writes).toBe(0)
})

test('import auth does not gate sibling /agent routes such as device runtime tunnels', async () => {
  const shared = new Hono().route('/agent', agent.mount()).route(
    '/agent',
    new Hono().get('/devices/d/runtime-tunnel', (c) => c.text('tunnel')),
  )

  shared.onError(errorHandler)
  expect((await shared.request('/agent/devices/d/runtime-tunnel')).status).toBe(200)
  expect((await shared.request('/agent/bot-imports/export-skill')).status).toBe(401)
})

test('a preview that names no runtime takes the one a new Bot would, even when it is offline', async () => {
  online = false
  const response = await app.request(`/agent/bot-imports/preview?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture', 'content-type': 'application/zip' },
    body: 'not a ZIP',
  })

  // Past the destination check: only the upload is refused.
  expect(response.status).toBe(400)
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
    'invalid_bot_bundle',
  )
  expect(placed).toEqual(['default-box'])
})

test('an apply still names the runtime its preview placed the import on', async () => {
  const response = await app.request(`/agent/bot-imports/some-batch/apply?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
    body: JSON.stringify({ botKeys: [], chatKeys: [], enableSchedules: false }),
  })

  expect(response.status).toBe(400)
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
    'invalid_import_target',
  )
})

test('with no default runtime a preview takes the paused Box, and nothing asks the person', async () => {
  defaultFails = true
  const response = await app.request(`/agent/bot-imports/preview?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture', 'content-type': 'application/zip' },
    body: 'not a ZIP',
  })

  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
    'invalid_bot_bundle',
  )
  expect(placed).toEqual(['paused-box'])
})

test("with no default runtime a teammate's or a shared computer never takes the import", async () => {
  defaultFails = true
  ownRuntimes = false
  const response = await app.request(`/agent/bot-imports/preview?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture', 'content-type': 'application/zip' },
    body: 'not a ZIP',
  })

  expect(response.status).toBeGreaterThanOrEqual(400)
  expect(placed).toEqual([])
})

test("a ready team agent takes the import before the caller's own paused Box", async () => {
  teamAgent = true
  const response = await app.request(`/agent/bot-imports/preview?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fixture', 'content-type': 'application/zip' },
    body: 'not a ZIP',
  })

  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
    'invalid_bot_bundle',
  )
  expect(placed).toEqual(['team-agent'])
})

test('a ZIP over 100 MB is refused with 413, and one of exactly 100 MB reaches the ZIP check', async () => {
  const over = await request('preview', 'x'.repeat(100_000_001), 'application/zip')
  const exact = await request('preview', 'x'.repeat(100_000_000), 'application/zip')

  expect(over.status).toBe(413)
  expect(await over.json()).toMatchObject({ error: { code: 'import_size_limit' } })
  expect(exact.status).toBe(400)
  expect(reads).toBe(0)
  expect(writes).toBe(0)
})

test('the export instructions download as a skill file', async () => {
  const response = await app.request('/agent/bot-imports/export-skill', {
    headers: { authorization: 'Bearer fixture' },
  })

  expect(response.status).toBe(200)
  expect(response.headers.get('content-disposition')).toBe('attachment; filename="SKILL.md"')
  expect(await response.text()).toContain('name: grok-bot-export')
})

test('the Orca export instructions download from their own path', async () => {
  const response = await app.request('/agent/bot-imports/orca-export-skill', {
    headers: { authorization: 'Bearer fixture' },
  })

  expect(response.status).toBe(200)
  expect(await response.text()).toContain('name: orca-bot-export')
})

test('a staged import is read without a change, and discarded on its own path', async () => {
  stored = {
    id: 'b1',
    teamId,
    userId: caller,
    runtimeId: 'fixture',
    agentRuntime: 'codex',
    manifest: { bots: [], chats: [] },
    items: [],
  }
  const call = (path: string, method: string) =>
    app.request(`/agent/bot-imports/${path}${query}`, {
      method,
      headers: { authorization: 'Bearer fixture' },
    })
  const read = await call('b1', 'GET')

  expect(read.status).toBe(200)
  expect(await read.json()).toMatchObject({ id: 'b1', running: false })
  expect(writes).toBe(0)
  expect((await call('b1/stage', 'DELETE')).status).toBe(204)
  expect(writes).toBe(1)
})
