// End to end over the real `/mcp-tools` endpoint, the real tool modules and a real
// database: an Antigravity conversation sees every tool under its own name, as its
// prompts name them, and runs one directly. Antigravity loads MCP tools lazily, so
// their size no longer has to fit its old declaration budget (#4148).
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
const TITLE = 'Antigravity reaches every tool'

// Only the identity checks are stood in for: they call the account service, not this
// backend. Everything the test is about — the runtime, the tools, their data — is real.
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

  return ((await response.json()) as { result: any }).result
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('an Antigravity conversation', () => {
  beforeAll(async () => {
    await connectDb()
    await upsertConversationShell({
      sessionId: SESSION,
      userId: USER,
      teamId: TEAM,
      title: TITLE,
      firstMessage: 'hi',
      locale: 'en',
      agentRuntime: 'antigravity',
    })
  })
  afterAll(async () => {
    await closeDb()
  })

  test('declares every tool under the name its prompts use', async () => {
    const { tools } = (await rpc('tools/list')) as { tools: { name: string }[] }
    const names = tools.map((tool) => tool.name)

    expect(names).toEqual(
      expect.arrayContaining([
        'channel_post',
        'request_user_decision',
        'list_recent_conversations',
        'render_artifact',
        'local_exec',
        'get_kubeconfig',
      ]),
    )
    expect(names).not.toContain('nuphos_tool')

    const { instructions } = (await rpc('initialize')) as { instructions: string }

    expect(instructions).not.toContain('nuphos_tool')
  })

  test('runs a tool called by its own name', async () => {
    const ran = await rpc('tools/call', {
      name: 'list_recent_conversations',
      arguments: { label: 'Listing this conversation', search: TITLE },
    })

    expect(ran.isError).toBeUndefined()
    expect(ran.structuredContent.conversations.map((c: { title: string }) => c.title)).toContain(
      TITLE,
    )
  })
})
