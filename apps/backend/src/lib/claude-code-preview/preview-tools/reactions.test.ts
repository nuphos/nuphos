import { beforeEach, expect, test, spyOn } from 'bun:test'

import { agentConversations, agentMessages } from '@/lib/agent/db'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useChannelChat } from '@/lib/test/doubles/channel-chat'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { reactionToolModule } from './reactions'

import type { PreviewToolContext } from '../preview-tool-context'
import type { AgentConversation, AgentMessage } from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'

const CHANNEL = '00000000-0000-4000-8000-000000000001'
const OTHER_CHANNEL = '00000000-0000-4000-8000-000000000002'
let memory = portabilityDb()
let ownerOnTeam = true
let effects: string[] = []

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useIdentity({
  getTeamMembership: async () => (ownerOnTeam ? ({ role: 'MEMBER' } as never) : null),
})
useAgentDb({
  appendConversationMessages: async () => {
    effects.push('appendConversationMessages')

    return true
  },
})
useChannelChat({
  wakeChannelAgents: async () => {
    effects.push('wakeChannelAgents')
  },
})

async function seed(sessionId: string, extra: Partial<AgentConversation> = {}) {
  await agentConversations().insertOne({
    _id: sessionId as never,
    sessionId,
    userId: 'owner',
    teamId: 'team',
    title: `${sessionId} title`,
    firstMessage: '',
    messageCount: 2,
    createdAt: new Date(),
    lastActiveAt: new Date('2026-12-01T00:00:00Z'),
    ...extra,
  })
}

async function seedMessage(sessionId: string, messageId: string, extra: Partial<AgentMessage>) {
  await agentMessages().insertOne({
    sessionId,
    userId: 'owner',
    messageId,
    index: 0,
    role: 'user',
    parts: [{ type: 'text', text: 'Can you check the build?' }],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  })
}

const person = (id: string, displayName: string) => ({
  metadata: {
    version: 1 as const,
    sender: { type: 'user' as const, id, displayName },
    source: 'nuphos' as const,
    sentAt: '2026-12-01T00:00:00Z',
  },
})
const bot = (id: string) => ({
  metadata: {
    version: 1 as const,
    sender: { type: 'agent' as const, id, displayName: 'Other Bot' },
    source: 'agent.thread' as const,
    sourceSessionId: id,
    sentAt: '2026-12-01T00:00:00Z',
  },
})

const tool = (sessionId: string) =>
  reactionToolModule().handlers({
    userId: 'owner',
    teamId: 'team',
    sessionId,
    locale: 'en',
  } as PreviewToolContext).message_react!
const stored = async (sessionId: string, messageId: string) =>
  (await agentMessages().findOne({ sessionId, messageId }))?.reactions

beforeEach(async () => {
  memory = portabilityDb()
  ownerOnTeam = true
  effects = []
  await seed(CHANNEL, {
    kind: 'channel',
    agentSessionIds: ['agent-a', 'agent-b'],
    agentReadIndex: { 'agent-b': 0 },
  })
  await seed(OTHER_CHANNEL, { kind: 'channel', agentSessionIds: ['agent-b'] })
  await seed('agent-a', { title: 'Ada', avatar: '07-ada' })
  await seed('agent-b', { avatar: '05-rembrandt' })
  await seedMessage(CHANNEL, 'post-alice', person('alice', 'Alice'))
  await seedMessage(CHANNEL, 'post-bot', { index: 1, ...bot('agent-b') })
  await seedMessage(OTHER_CHANNEL, 'post-other', person('alice', 'Alice'))
  await seedMessage('agent-a', 'typed', { parts: [{ type: 'text', text: 'Thanks!' }] })
  await seedMessage('agent-a', 'answer', { index: 1, role: 'assistant' })
})

test('an agent reacts to a person’s post in its channel, as itself, and removes it', async () => {
  const added = await tool('agent-a')({
    label: 'x',
    channelId: CHANNEL,
    messageId: 'post-alice',
    emoji: '👀',
    action: 'add',
  })

  expect(added).toMatchObject({ structuredContent: { added: true, emoji: '👀' } })
  expect(await stored(CHANNEL, 'post-alice')).toMatchObject([
    { emoji: '👀', by: { type: 'agent', id: 'agent-a', name: 'Ada' } },
  ])
  await tool('agent-a')({
    label: 'x',
    channelId: CHANNEL,
    messageId: 'post-alice',
    emoji: '👀',
    action: 'remove',
  })
  expect(await stored(CHANNEL, 'post-alice')).toEqual([])
})

test('an agent reacts to its owner’s message in its own conversation', async () => {
  await tool('agent-a')({ label: 'x', messageId: 'typed', emoji: '👍', action: 'add' })

  expect(await stored('agent-a', 'typed')).toHaveLength(1)
})

test('an agent never reacts to an agent’s message', async () => {
  for (const [sessionId, messageId] of [
    [CHANNEL, 'post-bot'],
    [undefined, 'answer'],
  ] as const) {
    const result = await tool('agent-a')({
      label: 'x',
      channelId: sessionId,
      messageId,
      emoji: '👍',
      action: 'add',
    })

    expect(JSON.stringify(result)).toContain('only to a person')
  }
})

test('an agent reacts only in a channel it is in, and only with an emoji', async () => {
  const outside = await tool('agent-a')({
    label: 'x',
    channelId: OTHER_CHANNEL,
    messageId: 'post-other',
    emoji: '👍',
    action: 'add',
  })

  expect(JSON.stringify(outside)).toContain('not in that channel')
  const text = await tool('agent-a')({
    label: 'x',
    channelId: CHANNEL,
    messageId: 'post-alice',
    emoji: 'yes',
    action: 'add',
  })

  expect(text).toMatchObject({ isError: true })
  expect(await stored(OTHER_CHANNEL, 'post-other')).toBeUndefined()
  expect(await stored(CHANNEL, 'post-alice')).toBeUndefined()
})

test('an agent whose owner left the team cannot react', async () => {
  ownerOnTeam = false
  const result = await tool('agent-a')({
    label: 'x',
    channelId: CHANNEL,
    messageId: 'post-alice',
    emoji: '👍',
    action: 'add',
  })

  expect(JSON.stringify(result)).toContain('no longer on the team')
})

test('an agent’s reaction wakes no other agent and posts nothing', async () => {
  await tool('agent-a')({
    label: 'x',
    channelId: CHANNEL,
    messageId: 'post-alice',
    emoji: '✅',
    action: 'add',
  })
  const channel = await agentConversations().findOne({ sessionId: CHANNEL })
  const self = await agentConversations().findOne({ sessionId: 'agent-a' })

  expect(effects).toEqual([])
  expect(channel).toMatchObject({ messageCount: 2, agentReadIndex: { 'agent-b': 0 } })
  expect(channel?.lastActiveAt).toEqual(new Date('2026-12-01T00:00:00Z'))
  // Unlike a post, it leaves nothing to wake the channel with when the turn ends.
  expect(self?.channelWakes).toBeUndefined()
  expect(await agentMessages().countDocuments({ sessionId: CHANNEL })).toBe(2)
})

test('a refused reaction logs who called and why', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => null)

  try {
    await tool('agent-a')({
      label: 'x',
      channelId: OTHER_CHANNEL,
      messageId: 'post-other',
      emoji: '✅',
      action: 'add',
    })

    expect(
      warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>),
    ).toContainEqual(
      expect.objectContaining({
        event: 'agent.channel.refused',
        reason: 'non_member',
        session_id: 'agent-a',
        team_id: 'team',
        channel_id: OTHER_CHANNEL,
      }),
    )
  } finally {
    warn.mockRestore()
  }
})
