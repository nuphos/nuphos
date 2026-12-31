// Same init-order guard as the sibling preview tests.
import '@/routes/agent'

import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { mintCliToken } from '@/lib/identity/cli-tokens'
import { createUserSession } from '@/lib/identity/sessions'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useThreadRuntime } from '@/lib/test/doubles/thread-runtime'
import { legacyRunJwt } from '@/lib/test/legacy-run-jwt'
import { requireAuth } from '@/middleware/auth'

import type { AgentConversation } from '@/lib/agent/db'

const ME = '111111111111111111111111'
const TEAM = '222222222222222222222222'
const credentials: Record<string, unknown>[] = []
let fullAccessOn: boolean

useDb({
  db: () => ({
    collection: (name: string) => ({
      insertOne: async (doc: Record<string, unknown>) => {
        credentials.push(doc)
      },
      updateOne: async () => ({ modifiedCount: 1 }),
      findOne: async (filter: Record<string, unknown>) =>
        name === 'users'
          ? {
              _id: new ObjectId(ME),
              email: 'me@example.com',
              username: 'me',
              createdAt: new Date(),
            }
          : (credentials.find((doc) => doc.secretHash === filter.secretHash) ?? null),
    }),
  }),
})
useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) as never })
useAutoModeStore({
  getSessionBypass: async () => fullAccessOn,
  setFullAccess: async (_session, _person, enabled) => {
    fullAccessOn = enabled

    return true
  },
  modeSource: async (session) => session,
})
useThreadRuntime({ setThreadModel: async () => ({}) })
useAgentDb({
  getConversationBySessionId: async () =>
    ({ sessionId: 's1', userId: ME, teamId: TEAM }) as AgentConversation,
  recordAgentEvent: () => undefined,
})
const { mcp } = await import('./mcp')

beforeEach(() => {
  fullAccessOn = false
})

const turnOnFullAccess = (token: string) =>
  mcp.request('/', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'nuphos_update_session',
        arguments: { session_id: 's1', full_access: true },
      },
    }),
  })

async function fullAccess(token: string) {
  const response = await turnOnFullAccess(token)

  return ((await response.json()) as { result: { isError?: boolean } }).result
}

test('the token an agent run signs in with cannot turn on Full Access over MCP', async () => {
  const { token } = await mintCliToken({ kind: 'agent', userId: ME, teamId: TEAM, name: 'Run' })

  expect((await fullAccess(token)).isError).toBe(true)
  expect(fullAccessOn).toBe(false)
})

test('the person’s own sign-in still can', async () => {
  expect((await fullAccess(await createUserSession(ME))).isError).toBeFalsy()
  expect(fullAccessOn).toBe(true)
})

test('a run JWT from an older version signs in to neither MCP nor the API', async () => {
  const token = legacyRunJwt(ME)
  const api = new Hono()
    .use(requireAuth)
    .get('/agent/conversations', (c) => c.text('ok'))
    .onError(errorHandler)
  const list = (bearer: string) =>
    api.request('/agent/conversations', { headers: { authorization: `Bearer ${bearer}` } })

  expect((await turnOnFullAccess(token)).status).toBe(401)
  expect(fullAccessOn).toBe(false)
  expect((await list(token)).status).toBe(401)
  expect((await list(await createUserSession(ME))).status).toBe(200)
})
