import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { options } from '@/lib/test/credential-options-fixture'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { useSlackAgentBot } from '@/lib/test/doubles/slack-agent-bot'

import type { AgentConversation } from '@/lib/agent/db'
import type { ConversationTranscriptSync } from '@/lib/agent/db/transcript-types'

const OWNER = '64b5f1c2e4b0a1d2c3e4f5a6'
const TEAM = '64b5f1c2e4b0a1d2c3e4f5b7'
const RUNTIME_ID = 'local-runtime-1'

let existing: AgentConversation | null = null
let syncIsNew = true
const synced: ConversationTranscriptSync[] = []
const bypassInits: [string, string, boolean][] = []
// What the token is besides its person: an agent run or a CLI token.
let caller: Record<string, unknown> = {}

useIdentity({
  authenticateToken: () => Promise.resolve({ user: { id: OWNER }, ...caller }),
  getTeamMembership: () => Promise.resolve({ role: 'MEMBER' }),
})
useCredentialOptions({ getAgentCredentialOptions: () => Promise.resolve(options) })
useSlackAgentBot({ getSlackAgentThreadBySessionId: () => Promise.resolve(null) })
useRuntimeCatalog({
  requireRuntimeInstance: (_teamId, runtimeId) =>
    Promise.resolve({
      id: runtimeId,
      provider: 'claude-code',
      label: 'My Mac',
      status: 'active',
      kind: 'local',
      createdAt: '',
    }),
})
useAgentDb({
  getConversationBySessionId: () => Promise.resolve(existing),
  syncConversationTranscript: (data) => {
    synced.push(data)

    return Promise.resolve({ isNew: syncIsNew })
  },
})
useAutoModeStore({
  initializeSessionBypass: (sessionId, userId, enabled) => {
    bypassInits.push([sessionId, userId, enabled])

    return Promise.resolve()
  },
})
useDb({
  db: () => ({
    collection: () => ({
      find: () => {
        const cursor = {
          toArray: () =>
            Promise.resolve([
              {
                messageId: 'm0',
                role: 'user',
                parts: [{ type: 'text', text: 'first' }],
                index: 0,
              },
            ]),
          sort: () => cursor,
          limit: () => cursor,
        }

        return cursor
      },
      findOne: () => Promise.resolve(null),
    }),
  }),
})

await import('./routes-conversations-mutations')
const { agent } = await import('./router')
const app = new Hono().route('/agent', agent).onError(errorHandler)

function putTranscript(sessionId: string, body: Record<string, unknown>) {
  return app.request(`/agent/conversations/${sessionId}/transcript?teamId=${TEAM}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  existing = null
  syncIsNew = true
  synced.length = 0
  bypassInits.length = 0
  caller = {}
})

test('import forwards workspace bound to the verified runtime and initializes bypass mode', async () => {
  const response = await putTranscript('fork-1', {
    title: 'Project task',
    agentRuntime: 'claude-code',
    runtimeId: RUNTIME_ID,
    messages: [],
    import: true,
    workspace: { kind: 'folder', path: '/Users/dev/project' },
    permissionMode: 'bypass',
  })

  expect(response.status).toBe(200)
  expect(synced).toHaveLength(1)
  expect(synced[0]?.workspace).toEqual({
    kind: 'folder',
    path: '/Users/dev/project',
    runtimeId: RUNTIME_ID,
  })
  expect(bypassInits).toEqual([['fork-1', OWNER, true]])
})

test('import with auto permissionMode initializes bypass as false', async () => {
  const response = await putTranscript('fork-auto', {
    title: 'Project task',
    agentRuntime: 'claude-code',
    runtimeId: RUNTIME_ID,
    messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    import: true,
    permissionMode: 'auto',
  })

  expect(response.status).toBe(200)
  expect(bypassInits).toEqual([['fork-auto', OWNER, false]])
})

test.each([
  ['an agent run', { agentRun: true }],
  ['an agent token', { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }],
])('%s imports a new session without Full Access, even when it asks for it', async (_who, as) => {
  caller = as
  const response = await putTranscript('fork-agent', {
    title: 'Project task',
    agentRuntime: 'claude-code',
    runtimeId: RUNTIME_ID,
    messages: [],
    import: true,
    permissionMode: 'bypass',
  })

  expect(response.status).toBe(200)
  expect(synced).toHaveLength(1)
  expect(bypassInits).toEqual([['fork-agent', OWNER, false]])
})

test('a personal token imports a new session with Full Access when it asks for it', async () => {
  caller = { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } }
  const response = await putTranscript('fork-personal', {
    title: 'Project task',
    agentRuntime: 'claude-code',
    runtimeId: RUNTIME_ID,
    messages: [],
    import: true,
    permissionMode: 'bypass',
  })

  expect(response.status).toBe(200)
  expect(bypassInits).toEqual([['fork-personal', OWNER, true]])
})

const agents: [string, Record<string, unknown>][] = [
  ['an agent run', { agentRun: true }],
  ['an agent token', { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }],
]
const importWith = (credentialAccess?: unknown) =>
  putTranscript('fork-fewer', { title: 'Task', messages: [], import: true, credentialAccess })

test.each(agents)('%s can import a session with fewer connections', async (_who, as) => {
  caller = as
  const response = await importWith({
    githubInstallationIds: [],
    deviceIds: ['mac'],
    allDevices: true,
  })

  expect(response.status).toBe(200)
  // The computer it also asked for is not given.
  expect(synced[0]?.initialCredentialAccess).toMatchObject({
    githubInstallationIds: [],
    deviceIds: [],
    updatedBy: OWNER,
  })
  expect(synced[0]?.initialCredentialAccess).not.toHaveProperty('allDevices')
  // One created by its person meanwhile keeps what they chose.
  expect(synced[0]?.credentialAccess).toBeUndefined()
})

test.each(agents)(
  '%s imports with the default when it asks for more or nothing',
  async (_who, as) => {
    caller = as
    await importWith({ allCredentials: true, allDevices: true })
    await importWith()

    expect(synced).toHaveLength(2)
    for (const sync of synced) {
      expect(sync.credentialAccess).toBeUndefined()
      expect(sync.initialCredentialAccess).toBeUndefined()
    }
  },
)

test('subsequent import chunks and non-new syncs do not overwrite workspace or permissionMode', async () => {
  existing = {
    sessionId: 'fork-chunked',
    userId: OWNER,
    teamId: TEAM,
    title: 'Chunked',
    firstMessage: 'first',
    messageCount: 1,
    agentRuntime: 'claude-code',
    runtimeId: RUNTIME_ID,
    createdAt: new Date(),
    lastActiveAt: new Date(),
  }
  syncIsNew = false

  const response = await putTranscript('fork-chunked', {
    title: 'Chunked',
    agentRuntime: 'claude-code',
    runtimeId: RUNTIME_ID,
    messages: [{ id: 'm1', role: 'assistant', parts: [{ type: 'text', text: 'reply' }] }],
    baseIndex: 1,
    import: true,
    workspace: { kind: 'folder', path: '/Users/dev/other' },
    permissionMode: 'bypass',
    credentialAccess: { githubInstallationIds: [] },
  })

  expect(response.status).toBe(200)
  expect(synced).toHaveLength(1)
  expect(synced[0]?.credentialAccess).toBeUndefined()
  expect(synced[0]?.initialCredentialAccess).toBeUndefined()
  expect(synced[0]?.workspace).toBeUndefined()
  expect(bypassInits).toEqual([])
})

test('non-import transcript sync ignores workspace and permissionMode', async () => {
  const response = await putTranscript('plain-sync', {
    title: 'Plain',
    messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    workspace: { kind: 'folder', path: '/Users/dev/project' },
    permissionMode: 'bypass',
  })

  expect(response.status).toBe(200)
  expect(synced).toHaveLength(1)
  expect(synced[0]?.workspace).toBeUndefined()
  expect(bypassInits).toEqual([])
})

test('import without a verified runtimeId does not attach a folder workspace', async () => {
  const response = await putTranscript('fork-no-runtime', {
    title: 'No runtime',
    agentRuntime: 'claude-code',
    messages: [],
    import: true,
    workspace: { kind: 'folder', path: '/Users/dev/project' },
    permissionMode: 'bypass',
  })

  expect(response.status).toBe(200)
  expect(synced).toHaveLength(1)
  expect(synced[0]?.workspace).toBeUndefined()
  expect(bypassInits).toEqual([['fork-no-runtime', OWNER, true]])
})

test('rejects invalid workspace or permissionMode on transcript PUT', async () => {
  const badWorkspace = await putTranscript('fork-bad-ws', {
    title: 'Bad workspace',
    messages: [],
    import: true,
    workspace: { kind: 'folder', path: 'relative/path' },
  })
  const badMode = await putTranscript('fork-bad-mode', {
    title: 'Bad mode',
    messages: [],
    import: true,
    permissionMode: 'full-access',
  })

  expect(badWorkspace.status).toBe(400)
  expect(badMode.status).toBe(400)
  expect(synced).toEqual([])
  expect(bypassInits).toEqual([])
})

test('a long client title is stored like the transcript', async () => {
  // Fictional, placed across the title's length limit.
  const title = `${'x'.repeat(105)} ghp_${'abcDEF123456'.repeat(3)}`

  await putTranscript('s', { title, messages: [] })
  expect(synced.at(-1)?.title).toStartWith('xxx')
  expect(synced.at(-1)?.title).not.toContain('ghp_')
})
