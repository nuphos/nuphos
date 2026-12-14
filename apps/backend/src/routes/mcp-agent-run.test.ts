// Same init-order guard as the sibling preview tests.
import '@/routes/agent'

import { beforeEach, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useThreadRuntime } from '@/lib/test/doubles/thread-runtime'

import type { AgentConversation } from '@/lib/agent/db'

const ME = '111111111111111111111111'
let fullAccessOn: boolean

// `run` is the token the backend gives an agent run; `session` is the person's sign-in.
useIdentity({
  authenticateToken: async (token) =>
    ({ user: { id: ME }, ...(token === 'run' ? { agentRun: true } : {}) }) as never,
  getTeamMembership: async () => ({ role: 'MEMBER' }) as never,
})
useAutoModeStore({
  getSessionBypass: async () => fullAccessOn,
  setSessionBypass: async (_session, _user, enabled) => {
    fullAccessOn = enabled
  },
  modeSource: async (session) => session,
})
useThreadRuntime({ setThreadModel: async () => ({}) })
useAgentDb({
  getConversationBySessionId: async () =>
    ({ sessionId: 's1', userId: ME, teamId: 't1' }) as AgentConversation,
  recordAgentEvent: () => undefined,
})
const { mcp } = await import('./mcp')

beforeEach(() => {
  fullAccessOn = false
})

async function fullAccess(token: string) {
  const response = await mcp.request('/', {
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

  return ((await response.json()) as { result: { isError?: boolean } }).result
}

test('an agent run’s token cannot turn on Full Access over MCP', async () => {
  expect((await fullAccess('run')).isError).toBe(true)
  expect(fullAccessOn).toBe(false)
})

test('the person’s own sign-in still can', async () => {
  expect((await fullAccess('session')).isError).toBeFalsy()
  expect(fullAccessOn).toBe(true)
})
