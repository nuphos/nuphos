// End to end over the real `/mcp-tools` endpoint, the real tool modules and a real
// database: an Antigravity conversation reaches the tools #5108 asked for, which the
// old allowlist left undeclarable, and its declarations still fit the budget (#4148).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { ObjectId } from 'mongodb'

import { upsertConversationShell } from '@/lib/agent/db/conversations'
import { CREDENTIALS_MCP_SURFACE } from '@/lib/claude-code-preview/credentials-mcp'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { DISPATCH_TOOL } from '@/lib/claude-code-preview/preview-tools/antigravity-dispatcher'
import { closeDb, connectDb } from '@/lib/db'
import { useAgentsIdentity } from '@/lib/test/doubles/agents-identity'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'
import { agentSessions } from '@/routes/agent-sessions'

const USER = new ObjectId().toHexString()
const TEAM = new ObjectId().toHexString()
const SESSION = new ObjectId().toHexString()
const TITLE = 'Antigravity reaches every tool'

// Antigravity's measured budget for every MCP server's declarations, as in #4517.
const ANTIGRAVITY_BUDGET = 32 * 1024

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

const call = (args: Record<string, unknown>) =>
  rpc('tools/call', { name: DISPATCH_TOOL, arguments: args })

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

  test('declares one tool that names all of them, inside the budget', async () => {
    const { tools } = (await rpc('tools/list')) as {
      tools: { name: string; description?: string; inputSchema: any }[]
    }

    expect(tools.map((tool) => tool.name)).toEqual([DISPATCH_TOOL])
    const reachable: string[] = tools[0]!.inputSchema.properties.tool.enum

    // The tools #5108 asked for, every one of them outside the old allowlist.
    expect(reachable).toEqual(
      expect.arrayContaining([
        'local_upload',
        'local_download',
        'local_terminal',
        'local_browser',
        'list_recent_conversations',
        'read_conversation',
        'update_user_decision',
        'withdraw_user_decision',
        'get_kubeconfig',
        'render_artifact',
        'render_chart',
        'bind_session_resource',
        'unlink_session_resource',
        'list_session_resources',
      ]),
    )

    const { instructions } = (await rpc('initialize')) as { instructions: string }
    const total =
      Buffer.byteLength(JSON.stringify(tools)) +
      Buffer.byteLength(JSON.stringify(CREDENTIALS_MCP_SURFACE.toolDefinitions)) +
      Buffer.byteLength(instructions) +
      Buffer.byteLength(CREDENTIALS_MCP_SURFACE.instructions)

    expect(total).toBeLessThanOrEqual(ANTIGRAVITY_BUDGET)
  })

  test('reads a tool its allowlist dropped, then runs it', async () => {
    const schema = await call({ tool: 'list_recent_conversations' })

    expect(schema.structuredContent.inputSchema.properties.search).toBeDefined()

    const ran = await call({
      tool: 'list_recent_conversations',
      arguments: { label: 'Listing this conversation', search: TITLE },
    })

    expect(ran.isError).toBeUndefined()
    expect(ran.structuredContent.conversations.map((c: { title: string }) => c.title)).toContain(
      TITLE,
    )
  })
})
