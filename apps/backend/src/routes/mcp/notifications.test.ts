import '@/routes/agent'

import { beforeEach, expect, test } from 'bun:test'

import { config } from '@/config'
import { mcpResourceUrl } from '@/lib/oauth/metadata'
import { signAccessToken } from '@/lib/oauth/tokens'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useOauthConnections } from '@/lib/test/doubles/oauth-connections'
import { usePendingQueue } from '@/lib/test/doubles/pending-queue'

let readable = false
let report: { id: string; status: 'done'; summary: string; data?: object; at: Date } | undefined
let parentSessionId: string | undefined

const USER = {
  id: '111111111111111111111111',
  email: 'ada@example.com',
  name: 'Ada',
}

useIdentity({
  authenticateToken: async () => ({ user: USER }),
  getNuphosUserForCredential: async (id: string) => (id === USER.id ? USER : null) as never,
})
useOauthConnections({ isConnectionLive: async () => true })
useAgentRunStore({ getActiveAgentRunForSession: async () => null })
usePendingQueue({ queuedAnswers: async () => new Map() })
useAgentDb({
  getReadableConversation: async () =>
    readable
      ? {
          sessionId: 'task',
          userId: '111111111111111111111111',
          teamId: '222222222222222222222222',
          messageCount: 2,
          taskReport: report,
          ...(parentSessionId ? { parentSessionId } : {}),
        }
      : null,
  getLatestAssistantMessage: async () => ({
    index: 1,
    role: 'assistant',
    parts: [{ type: 'text', text: 'Saved answer' }],
  }),
})
const { mcp } = await import('../mcp')

beforeEach(() => {
  readable = false
  report = undefined
  parentSessionId = undefined
})
test('a subscription requires the same MCP bearer authentication', async () => {
  expect((await mcp.request('/?session_id=task')).status).toBe(401)
})
test('generic MCP GET without a subscription stays unsupported', async () => {
  expect((await mcp.request('/', { headers: { authorization: 'Bearer test' } })).status).toBe(405)
})
test('private, missing or revoked sessions cannot subscribe', async () => {
  expect(
    (await mcp.request('/?session_id=task', { headers: { authorization: 'Bearer test' } })).status,
  ).toBe(404)
})

test('a stored answer is replayable with the same stable id after reconnect', async () => {
  readable = true
  const { sessionNotification } = await import('./notifications')
  const first = await sessionNotification('task', '111111111111111111111111')
  const second = await sessionNotification('task', '111111111111111111111111')

  expect(first?.id).toBe(second?.id)
  expect(first?.notification.params).toMatchObject({ status: 'completed', answer: 'Saved answer' })
  report = { id: 'report', status: 'done', summary: 'Verified', at: new Date('2026-01-01') }
  const reported = await sessionNotification('task', '111111111111111111111111')

  expect(reported?.id).not.toBe(first?.id)
  expect(reported?.notification.params.task_report).toMatchObject({ id: 'report', status: 'done' })
})

test("a Task report's data reaches the notification unchanged", async () => {
  readable = true
  const data = { pr_url: 'https://github.com/o/r/pull/1', blocked_reason: null }

  report = { id: 'report', status: 'done', summary: 'Verified', data, at: new Date('2026-01-01') }
  const { sessionNotification } = await import('./notifications')
  const reported = await sessionNotification('task', '111111111111111111111111')

  expect(reported?.notification.params.task_report).toMatchObject({ data })
})

// #4747: an endpoint that started a session learns which of its events come from its Tasks.
test('a Task names the session above it', async () => {
  readable = true
  const { sessionNotification } = await import('./notifications')

  expect(
    (await sessionNotification('task', '111111111111111111111111'))?.notification.params,
  ).not.toHaveProperty('parent_session_id')
  parentSessionId = 'coordinator'
  expect(
    (await sessionNotification('task', '111111111111111111111111'))?.notification.params,
  ).toMatchObject({ parent_session_id: 'coordinator' })
})

test('SSE sends a JSON-RPC notification with a resumable id', async () => {
  readable = true
  const response = await mcp.request('/?session_id=task', {
    headers: { authorization: 'Bearer test' },
  })

  expect(response.headers.get('content-type')).toContain('text/event-stream')
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let data = ''

  while (!data.includes('notifications/nuphos/session')) {
    const next = await reader.read()

    if (next.done) throw new Error('subscription closed before the snapshot')
    data += decoder.decode(next.value)
  }
  await reader.cancel()
  expect(data).toContain('retry: 1000')
  expect(data).toMatch(/id: [a-f0-9]{64}/)
  expect(data).toContain('Saved answer')
})

test('an invalid reconnect cursor is rejected before streaming', async () => {
  readable = true
  const response = await mcp.request('/?session_id=task', {
    headers: { authorization: 'Bearer test', 'Last-Event-ID': 'invalid' },
  })

  expect(response.status).toBe(400)
})

test('concurrent subscriptions share a per-user bound and disconnect releases a slot', async () => {
  readable = true
  const { MCP_SUBSCRIPTION_LIMIT } = await import('./subscription-limit')
  const headers = { authorization: 'Bearer test' }
  const responses = await Promise.all(
    Array.from({ length: MCP_SUBSCRIPTION_LIMIT }, () =>
      mcp.request('/?session_id=task', { headers }),
    ),
  )
  const readers = responses.map((response) => response.body!.getReader())

  expect(responses.every((response) => response.status === 200)).toBe(true)
  // Another token for the same authenticated user cannot create a second pool.
  const rejected = await mcp.request('/?session_id=task', {
    headers: { authorization: 'Bearer another-token' },
  })

  expect(rejected.status).toBe(429)
  expect(rejected.headers.get('retry-after')).toBe('5')
  await Promise.all(
    readers.map(async (reader) => {
      await reader.read()
    }),
  )
  await readers[0]!.cancel()
  const { sessionNotification } = await import('./notifications')
  const snapshot = await sessionNotification('task', '111111111111111111111111')
  const next = await mcp.request('/?session_id=task', {
    headers: { ...headers, 'Last-Event-ID': snapshot!.id },
  })

  expect(next.status).toBe(200)
  const nextReader = next.body!.getReader()

  await nextReader.read()
  await Promise.all([nextReader.cancel(), ...readers.slice(1).map((reader) => reader.cancel())])
})

test('one user cannot use another user’s subscription slots', async () => {
  const { admitMcpSubscription, MCP_SUBSCRIPTION_LIMIT } = await import('./subscription-limit')
  const first = await Promise.all(
    Array.from({ length: MCP_SUBSCRIPTION_LIMIT }, () => admitMcpSubscription('limit-user-a')),
  )
  const other = await admitMcpSubscription('limit-user-b')

  expect(await admitMcpSubscription('limit-user-a')).toBe('limited')
  expect(typeof other).toBe('object')
  for (const slot of [...first, other]) if (typeof slot === 'object') await slot.release()
})

test('revoking access closes a stream and releases its subscription slot', async () => {
  readable = true
  const headers = { authorization: 'Bearer test' }
  const response = await mcp.request('/?session_id=task', { headers })
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let data = ''

  while (!data.includes('notifications/nuphos/session')) {
    const chunk = await reader.read()

    if (chunk.done) throw new Error('subscription closed before its initial event')
    data += decoder.decode(chunk.value)
  }
  readable = false
  while (!data.includes('access_revoked')) {
    const chunk = await reader.read()

    if (chunk.done) throw new Error('subscription closed without revocation notice')
    data += decoder.decode(chunk.value)
  }
  await reader.read()
  readable = true
  const { MCP_SUBSCRIPTION_LIMIT } = await import('./subscription-limit')
  const again = await Promise.all(
    Array.from({ length: MCP_SUBSCRIPTION_LIMIT }, () =>
      mcp.request('/?session_id=task', { headers }),
    ),
  )

  expect(again.every((item) => item.status === 200)).toBe(true)
  const readers = again.map((item) => item.body!.getReader())

  await Promise.all(readers.map((item) => item.read()))
  await Promise.all(readers.map((item) => item.cancel()))
})

test('an mcp-scoped OAuth token keeps its notification stream', async () => {
  readable = true
  const token = signAccessToken({
    userId: USER.id,
    clientId: 'mcp_client',
    grantId: 'grant-1',
    resource: mcpResourceUrl(config.auth.publicBaseUrl),
    issuer: config.auth.publicBaseUrl,
    scope: 'mcp',
    approvedAt: new Date(),
    ttlSec: 60,
  })
  const response = await mcp.request('/?session_id=task', {
    headers: { authorization: `Bearer ${token}` },
  })

  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  const reader = response.body!.getReader()
  const first = await reader.read()

  expect(new TextDecoder().decode(first.value)).toContain('connected')
  await reader.cancel()
})

test('a decisions-only OAuth token is refused the notification stream', async () => {
  readable = true
  const token = signAccessToken({
    userId: USER.id,
    clientId: 'mcp_client',
    grantId: 'grant-1',
    resource: mcpResourceUrl(config.auth.publicBaseUrl),
    issuer: config.auth.publicBaseUrl,
    scope: 'decisions',
    approvedAt: new Date(),
    ttlSec: 60,
  })
  const response = await mcp.request('/?session_id=task', {
    headers: { authorization: `Bearer ${token}` },
  })

  expect(response.status).toBe(403)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(await response.json()).toMatchObject({
    error: {
      code: -32000,
      message: expect.stringContaining('decisions scope'),
    },
  })
})
