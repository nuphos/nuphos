// Every real `nuphos-tools` tool states whether Nuphos asks before it runs, and the ones that
// say so do ask, on every runtime. The conversation has everything an optional tool waits for.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { startMode } from '@/lib/agent/auto-mode/store'
import { upsertConversationShell } from '@/lib/agent/db/conversations'
import { closeDb, connectDb } from '@/lib/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useSlackInstallations } from '@/lib/test/doubles/slack-installations'

import { nuphosToolsMcp } from './nuphos-tools-mcp'
import { handleOpenAbPermissionRequest } from './openab-permission-bridge'
import { TOOL_APPROVAL } from './tool-approval'

const TEAM = new ObjectId().toHexString()
const ASKED = [
  'local_browser',
  'local_cua',
  'local_download',
  'local_exec',
  'local_terminal',
  'local_upload',
  'vault_get',
]
const ctx = {
  userId: new ObjectId().toHexString(),
  teamId: TEAM,
  sessionId: new ObjectId().toHexString(),
  locale: 'en',
  slackThread: { teamId: 'T1', channelId: 'C1', threadTs: '100.1' },
}
const sorted = (names: string[]) => [...names].sort((a, b) => a.localeCompare(b))

useIdentity({ getTeamMembership: async () => ({ role: 'EDITOR', team: { id: TEAM } }) })
useSlackInstallations({
  resolveInstalledWorkspaceBot: async () => ({
    botToken: 'xoxb-test',
    workspaceName: 'Acme',
    nuphosTeamId: TEAM,
  }),
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('approval of every nuphos-tools tool', () => {
  const { recall } = config.meetings

  beforeAll(async () => {
    config.meetings.recall = {
      apiKey: 'test',
      region: 'us-west-2',
      webhookSecret: 'test',
      botsPerTeamPerDay: 1,
      defaultMonthlyIncludedMinutes: 0,
    }
    await connectDb()
    await upsertConversationShell({
      sessionId: ctx.sessionId,
      userId: ctx.userId,
      teamId: TEAM,
      title: 'Every tool',
      firstMessage: 'hi',
      locale: 'en',
      agentRuntime: 'codex',
    })
  })
  afterAll(async () => {
    config.meetings.recall = recall
    await closeDb()
  })

  test('each tool has an answer in TOOL_APPROVAL, and each answer has a tool', async () => {
    const { surface, tools } = await nuphosToolsMcp(ctx)
    const defined = surface.toolDefinitions.map((tool) => (tool as { name: string }).name)

    expect(sorted(defined)).toEqual(sorted(Object.keys(tools)))
    expect(sorted(defined)).toEqual(sorted(Object.keys(TOOL_APPROVAL)))
  })

  test('the tools that act on a computer or read a Vault item are the ones asked about', () => {
    expect(
      sorted(Object.keys(TOOL_APPROVAL).filter((name) => TOOL_APPROVAL[name] === 'ask')),
    ).toEqual(ASKED)
  })

  test.each(
    ['opencode', 'codex', 'claude-code', 'antigravity', undefined].flatMap((agentRuntime) =>
      ASKED.map((name) => [agentRuntime, name] as const),
    ),
  )('an automatic %p turn without Full Access does not run %s', async (agentRuntime, name) => {
    const { tools } = await nuphosToolsMcp({ ...ctx, agentRuntime, turnOrigin: 'trigger' })
    const result = await tools[name]!({})

    expect((result.content[0] as { text: string }).text).toStartWith(
      `Not run: nuphos-tools: ${name} needs approval`,
    )
    expect(result.isError).toBe(true)
  })

  test.each([['user' as const], ['trigger' as const]])(
    'with Full Access, a Codex %s turn is asked nothing for foreground computer input',
    async (turnOrigin) => {
      const full = { ...ctx, sessionId: new ObjectId().toHexString() }

      await upsertConversationShell({
        sessionId: full.sessionId,
        userId: full.userId,
        teamId: TEAM,
        title: 'Full Access',
        firstMessage: 'hi',
        locale: 'en',
        agentRuntime: 'codex',
      })
      await startMode(full.sessionId, full.userId, 'source-default')
      const frames: Record<string, unknown>[] = []
      // What the runtime asks first, then the call itself.
      const outcome = await handleOpenAbPermissionRequest({
        userId: full.userId,
        conversationId: full.sessionId,
        request: {
          sessionId: 'acp-1',
          toolCall: { toolCallId: 'call-1', title: 'mcp.nuphos-tools.local_cua' },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        },
        emit: (frame) => frames.push(frame),
        handleTool: () => {},
      })
      const { tools } = await nuphosToolsMcp({ ...full, agentRuntime: 'codex', turnOrigin })
      const result = await tools.local_cua!({
        tool: 'drag',
        arguments: { delivery_mode: 'foreground' },
      })

      expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
      expect(frames.map((frame) => frame.type)).toEqual(['authorization-decision'])
      // The call reached the device handler, which finds no computer in this test.
      expect((result.content[0] as { text: string }).text).toStartWith('No local device')
    },
  )
})
