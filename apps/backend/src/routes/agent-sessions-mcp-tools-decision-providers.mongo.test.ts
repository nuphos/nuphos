// End to end over the real `/mcp-tools` endpoint, the real decision tool and a real
// database: `request_user_decision` declares `gcp` as a Google Cloud project, and the
// per-value description leaves the validation of `providers` as it was (#6452).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { ObjectId } from 'mongodb'

import { upsertConversationShell } from '@/lib/agent/db/conversations'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { closeDb, connectDb } from '@/lib/db'
import { useAgentsIdentity } from '@/lib/test/doubles/agents-identity'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'
import { agentSessions } from '@/routes/agent-sessions'

const USER = new ObjectId().toHexString()
const TEAM = new ObjectId().toHexString()
const SESSION = new ObjectId().toHexString()

useTokenRevocation({ isTokenRevoked: async () => false, inheritRevocation: async () => false })
useAgentsIdentity({
  verifyAgentForActor: async (userId, owner, sessionId) => ({
    userId,
    sessionId,
    conversationOwnerUserId: owner,
  }),
})
useIdentity({ getTeamMembership: async () => ({ role: 'EDITOR', team: { id: TEAM } }) })

async function rpc(method: string, params?: unknown) {
  const token = await mintPreviewMcpToken({
    userId: USER,
    sessionId: SESSION,
    teamId: TEAM,
    apiOrigin: 'https://backend.test',
  })
  const response = await agentSessions.request(`/${SESSION}/teams/${TEAM}/mcp-tools`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })

  expect(response.status).toBe(200)

  return ((await response.json()) as { result?: any; error?: unknown }).result
}

const connect = (providers: string[]) =>
  rpc('tools/call', {
    name: 'request_user_decision',
    arguments: {
      label: 'Connect',
      category: 'integration',
      question: 'Connect a cloud account',
      providers,
    },
  })

describe.skipIf(!process.env.TEST_MONGODB_URI)('request_user_decision over /mcp-tools', () => {
  beforeAll(async () => {
    await connectDb()
    await upsertConversationShell({
      sessionId: SESSION,
      userId: USER,
      teamId: TEAM,
      title: 'Provider schema',
      firstMessage: 'hi',
      locale: 'en',
      agentRuntime: 'claude-code',
    })
  })
  afterAll(async () => {
    await closeDb()
  })

  test('declares gcp as a Google Cloud project, not the member Google account', async () => {
    const { tools } = (await rpc('tools/list')) as { tools: { name: string; inputSchema: any }[] }
    const tool = tools.find((t) => t.name === 'request_user_decision')!
    const items = JSON.stringify(tool.inputSchema.properties.providers.items)

    expect(items).toMatch(/"const":"gcp"[^}]*Never the member's own Google account/)
  })

  test('still accepts gcp and aws, and refuses an unknown provider', async () => {
    expect((await connect(['gcp'])).isError).toBeUndefined()
    expect((await connect(['aws'])).isError).toBeUndefined()
    expect((await connect(['nope'])).isError).toBe(true)
  })
})
