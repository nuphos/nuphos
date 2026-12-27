// A conversation whose selection has something in it keeps it: when a channel
// starts a turn, and when a conversation linked to a Slack thread is opened.
import '@/routes/agent'

import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { credentialArrayKeys } from '@/lib/agent/trigger-credential-access'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useAgentTranscript } from '@/lib/test/doubles/agent-transcript'
import { useChatPreviewTurn } from '@/lib/test/doubles/chat-preview-turn'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { useSlackAgentBot } from '@/lib/test/doubles/slack-agent-bot'

import { agent } from './router'

import type { AgentCredentialOptions } from './types'
import type { AgentConversation, AgentCredentialAccess } from '@/lib/agent/db'
import type { SlackAgentThread } from '@/lib/slack/agent-bot'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const ownerId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const viewerId = 'cccccccccccccccccccccccc'
const sessionId = 'keeps-selection'

let stored: AgentCredentialAccess | undefined
const written: AgentCredentialAccess[] = []
const conversation = () =>
  ({
    sessionId,
    userId: ownerId,
    teamId,
    title: 'Chat',
    visibility: 'team',
    credentialAccess: stored,
  }) as unknown as AgentConversation

useDb({
  db: () => ({
    collection: () => ({ findOne: async () => null, updateOne: async () => undefined }),
  }),
})
useIdentity({
  authenticateToken: async (token: string) => ({ user: { id: token } }),
  getTeamMembership: async () => ({ role: 'MEMBER' }),
  getTeamMembers: async () =>
    [ownerId, viewerId].map((id) => ({ id, name: id, email: '', avatarURL: '' })),
})
useAgentDb({
  getConversationBySessionId: async () => conversation(),
  getConversation: async () => conversation(),
  getConversationWithMessages: async () => ({ conversation: conversation(), messages: [] }),
  updateConversationCredentialAccess: async (_sessionId, _userId, _teamId, access) => {
    written.push(access)
    stored = access

    return conversation()
  },
})
// The owner can use one AWS role; every other kind is empty.
useCredentialOptions({
  getAgentCredentialOptions: async () =>
    new Proxy({} as AgentCredentialOptions, {
      get: (_target, key) => (key === 'awsRoles' ? [{ roleId: 'role-1' }] : []),
    }),
})
useAgentRunStore({ getActiveAgentRunForSession: async () => null })
useSessionExecutionState({ conversationExecutionState: async () => ({ state: 'idle' }) })
useSlackAgentBot({
  getSlackAgentThreadBySessionId: async () =>
    ({
      slackWorkspaceId: 'T1',
      slackChannelId: 'C1',
      slackThreadTs: '100.1',
      teamId,
      agentUserId: ownerId,
      sessionId,
      origin: 'slack',
    }) as SlackAgentThread,
})
useAgentTranscript({ persistAcceptedConversationTurn: async () => ({ isNew: false }) })
useClaudeCodePreviewRuntime({
  resolveConversationChatRuntime: async () => ({
    runtime: 'claude-code',
    endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'k' },
  }),
})
const { appendAgentRunFrame } = await import('./run-frames')

useChatPreviewTurn({
  runClaudeCodePreviewChatTurn: async (args) => {
    appendAgentRunFrame(args.run, 'data: {"type":"atlas-stream-done"}\n\n')
    args.run.done = true
  },
})
const { runAgentForTrigger } = await import('./trigger-run')

const app = new Hono().route('/agent', agent)
const open = async (userId: string) => {
  const res = await app.request(`/agent/conversations/${sessionId}?teamId=${teamId}`, {
    headers: { authorization: `Bearer ${userId}` },
  })

  expect(res.status).toBe(200)
}
const turn = (extra: Partial<Parameters<typeof runAgentForTrigger>[0]>) =>
  runAgentForTrigger({
    userId: ownerId,
    conversationOwnerUserId: ownerId,
    teamId,
    sessionId,
    messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    firstMessage: 'hi',
    source: 'slack.agent',
    ...extra,
  })
const slackReply = { workspaceId: 'T1', channelId: 'C1', threadTs: '100.1' } as never
const larkReply = { chatId: 'oc_1', messageId: 'om_1' } as never
const ways: [string, () => Promise<unknown>][] = [
  ['its owner opens it', () => open(ownerId)],
  ['a teammate opens it', () => open(viewerId)],
  ['the Slack app starts a turn', () => turn({ source: 'slack.agent' })],
  ['the Discord app starts a turn', () => turn({ source: 'discord.agent' })],
  ['a Slack thread starts a turn', () => turn({ source: 'slack.mention', slackReply })],
  ['a Lark thread starts a turn', () => turn({ source: 'lark.mention', larkReply })],
]

beforeEach(() => {
  stored = undefined
  written.length = 0
})

describe.each(ways)('when %s', (_name, act) => {
  test('a selection of only a personal account stays as it was', async () => {
    const chosen = {
      awsRoleIds: [],
      personalCredentialIds: ['github'],
    } as unknown as AgentCredentialAccess

    stored = structuredClone(chosen)
    await act()

    expect(written).toEqual([])
    expect(stored).toEqual(chosen)
  })

  test('a selection of any one kind stays as it was', async () => {
    for (const key of [...credentialArrayKeys, 'deviceIds' as const]) {
      stored = { [key]: ['one'] } as unknown as AgentCredentialAccess
      await act()
    }

    expect(written).toEqual([])
  })

  test('a conversation without a selection still gets the default one', async () => {
    await act()

    expect(written).toHaveLength(1)
    expect(written[0]?.awsRoleIds).toEqual(['role-1'])
  })
})
