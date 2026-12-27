import { describe, expect, test } from 'bun:test'

import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { useAgentsIdentity } from '@/lib/test/doubles/agents-identity'
import { useCredentialListing } from '@/lib/test/doubles/claude-code-credential-listing'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'
import { agentSessions } from '@/routes/agent-sessions'

// These routes take the same method and the same shape of path, so exchanging
// two of their ids still compiles. The team here has connected nothing: each
// handler then answers in its own words, which tells which one served the path.

const TEAM = '64b000000000000000000001'
const EDITOR = '64b0000000000000000000aa'
const VIEWER = '64b0000000000000000000bb'

useTokenRevocation({ isTokenRevoked: async () => false, inheritRevocation: async () => false })
useModels({ teamByosBindings: () => ({ findOne: async () => null }) })
useIdentity({
  getTeamMembership: async (userId: string, teamId: string) => ({
    role: userId === VIEWER ? 'VIEWER' : 'EDITOR',
    team: { id: teamId, name: 'Acme' },
  }),
})
useCredentialListing({ listSelectedCredentials: async () => [] })
useAgentsIdentity({
  verifyAgentForActor: async (
    userId: string,
    conversationOwnerUserId: string,
    sessionId: string,
  ) => ({ userId, sessionId, conversationOwnerUserId }),
})

async function send(method: string, path: string, userId = EDITOR) {
  const token = await mintPreviewMcpToken({
    userId,
    conversationOwnerUserId: userId,
    sessionId: 'conv-1',
    teamId: TEAM,
    apiOrigin: 'https://backend.test',
  })

  return await agentSessions.request(`/conv-1/teams/${TEAM}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  })
}

async function answer(method: string, path: string, userId = EDITOR) {
  const response = await send(method, path, userId)
  const body = (await response.json()) as { error: { code: string; message: string } }

  return { status: response.status, ...body.error }
}

const CLOUDS = ['tencent', 'aliyun', 'volcengine', 'huawei', 'azure']

describe('each /agent-sessions path is served by its own handler', () => {
  test.each(CLOUDS)('%s account credentials', async (cloud) => {
    expect(await answer('GET', `/${cloud}-accounts/${TEAM}/credentials`)).toMatchObject({
      status: 404,
      code: `${cloud}_account_not_found`,
    })
  })

  test.each(['POST', 'GET', 'DELETE'])('%s to a team and a personal MCP server', async (method) => {
    expect(await answer(method, '/mcp-servers/not-an-id')).toMatchObject({
      status: 400,
      message: expect.stringContaining('mcpServerId'),
    })
    expect(await answer(method, '/personal-mcp/not-a-provider')).toMatchObject({
      status: 404,
      code: 'personal_mcp_not_found',
    })
  })

  test('the selected credentials', async () => {
    const response = await send('GET', '/selected-credentials')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ credentials: [] })
  })

  test.each(['/mcp', '/mcp-tools'])('%s reads messages by POST only', async (path) => {
    expect(await answer('POST', path)).toMatchObject({ status: 400, message: 'Parse error' })
    expect((await send('GET', path)).status).toBe(405)
  })
})

test.each(CLOUDS)('a viewer gets no %s account credentials', async (cloud) => {
  expect(await answer('GET', `/${cloud}-accounts/${TEAM}/credentials`, VIEWER)).toMatchObject({
    status: 403,
    message: 'Requires one of: ADMINISTRATOR, EDITOR',
  })
})
