import { expect, spyOn, test } from 'bun:test'

import { agentConversations } from '@/lib/agent/db/shared'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useRuntimeModels } from '@/lib/test/doubles/runtime-models'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { applyPendingSessionConfig, queueOwnSessionConfig } from './own-session-config'
import { OpenAbAcpClient } from './openab-acp-client'
import { OpenAbRpcError } from './openab-acp-errors'
import { conversationSessionConfig, sessionConfigView } from './session-config'
import { recordSessionConfig, settledTurn } from './session-config-record'
import { storedPick } from './session-config-options'

import type { QueuedAttachment } from './session-config-record'

const TEAM = '64b000000000000000000001'
const memory = portabilityDb()

useDb({ db: () => memory })

const choices = (...values: string[]) => values.map((value) => ({ value, name: value }))
// What Claude Code reports after a turn on an account without extra usage.
const afterReply = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'opus',
    options: choices('opus', 'haiku'),
  },
  {
    id: 'effort',
    name: 'Effort',
    category: 'thought_level',
    currentValue: 'high',
    options: choices('default', 'low', 'high'),
  },
  {
    id: 'fast',
    name: 'Fast mode',
    currentValue: 'off',
    description: 'Faster responses — requires extra usage to be enabled for this account',
    options: choices('off', 'on'),
  },
]
const catalog = async () => ({
  models: [
    { id: 'opus', name: 'Opus' },
    { id: 'haiku', name: 'Haiku' },
  ],
  controls: {
    modelId: 'opus',
    effort: choices('default', 'low', 'high'),
    fast: choices('off', 'on'),
  },
})

useRuntimeModels({ runtimeModelCatalog: catalog })
useConversationChatRoute({
  resolveConversationChatRuntime: async () =>
    ({ endpoint: { url: 'ws://runtime', authKey: 'fixture' } }) as never,
})

async function conversation(
  sessionConfig?: unknown[],
  pendingSessionConfig?: { model?: string; effort?: string },
) {
  await agentConversations().deleteMany({})
  await agentConversations().insertOne({
    sessionId: 'chat',
    userId: 'owner',
    teamId: TEAM,
    runtimeId: 'runtime',
    title: 'Chat',
    avatar: '07-ada',
    firstMessage: '',
    messageCount: 1,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    claudeCodePreview: {
      openabSessionId: 'live',
      runtimeUrl: 'ws://runtime',
      runtimeDefaults: {},
      ...(sessionConfig ? { sessionConfig } : {}),
      ...(pendingSessionConfig ? { pendingSessionConfig } : {}),
    },
  } as never)
}
const chip = async () => {
  const stored = await agentConversations().findOne({ sessionId: 'chat' })

  return (await sessionConfigView(storedPick(stored?.claudeCodePreview), catalog)).options.map(
    ({ kind, currentValue }) => [kind, currentValue],
  )
}

// A conversation's own pick, made through update_task (#3503).
const queued = async () =>
  (
    (await agentConversations().findOne({ sessionId: 'chat' }))?.claudeCodePreview as
      QueuedAttachment | undefined
  )?.pendingSessionConfig
const SELF_PICK = { actorId: 'owner', agentSessionId: 'chat', via: 'update_thread' } as const

test('after a reply the chip shows the settings the session runs, including ones the runtime changed', async () => {
  // Fast mode was picked on; Claude Code then turned it off during the reply.
  await conversation([{ ...afterReply[2], kind: 'fast', currentValue: 'on' }])
  expect(await chip()).toContainEqual(['fast', 'on'])

  await recordSessionConfig(
    { getSessionConfigOptions: async () => ({ configOptions: afterReply }) },
    'chat',
    TEAM,
    'live',
  )

  expect(await chip()).toEqual([
    ['model', 'opus'],
    ['effort', 'high'],
    ['fast', 'off'],
  ])
})

test('a chat started on the agent defaults offers effort and fast before its first reply', async () => {
  await conversation()
  // Nothing was picked, so nothing is confirmed: every control is offered, none claims a value.
  expect(await chip()).toEqual([
    ['model', ''],
    ['effort', ''],
    ['fast', ''],
  ])

  await recordSessionConfig(
    { getSessionConfigOptions: async () => ({ configOptions: afterReply }) },
    'chat',
    TEAM,
    'live',
  )

  expect((await chip()).map(([kind]) => kind)).toEqual(['model', 'effort', 'fast'])

  // Claude Code reports its default model as "default"; the chip names the model it stands for.
  const onDefaults = afterReply.map((option) =>
    option.id === 'model'
      ? {
          ...option,
          currentValue: 'default',
          options: [{ value: 'default', name: 'Default', description: 'opus' }, ...option.options],
        }
      : { ...option, currentValue: option.id === 'effort' ? 'default' : option.currentValue },
  )

  await recordSessionConfig(
    { getSessionConfigOptions: async () => ({ configOptions: onDefaults }) },
    'chat',
    TEAM,
    'live',
  )

  expect(await chip()).toEqual([
    ['model', 'opus'],
    ['effort', 'default'],
    ['fast', 'off'],
  ])
})

test('a busy or replaced session leaves the stored settings alone', async () => {
  await conversation([{ ...afterReply[1], kind: 'effort', currentValue: 'low' }])
  const busy = {
    getSessionConfigOptions: async () => {
      throw new OpenAbRpcError('Session is responding', -32005)
    },
  }

  await recordSessionConfig(busy, 'chat', TEAM, 'live')
  await recordSessionConfig(
    { getSessionConfigOptions: async () => ({ configOptions: afterReply }) },
    'chat',
    TEAM,
    'an-older-session',
  )

  expect(await chip()).toContainEqual(['effort', 'low'])
  expect(await chip()).not.toContainEqual(['fast', 'off'])
})

test('a finished Claude Code turn stores its settings before it settles', async () => {
  await conversation([{ ...afterReply[2], kind: 'fast', currentValue: 'on' }])
  const session = {
    conversationId: 'chat',
    teamId: TEAM,
    openabSessionId: 'live',
    endpoint: { url: 'ws://runtime', provider: 'claude-code' },
  } as unknown as Parameters<typeof settledTurn>[1]
  const stop = await settledTurn(
    { getSessionConfigOptions: async () => ({ configOptions: afterReply }) },
    session,
    { stopReason: 'end_turn' },
    'OK',
  )

  expect(stop).toBe('end_turn')
  expect(await chip()).toContainEqual(['fast', 'off'])
})

test('a conversation stores its own model picks on the session attachment', async () => {
  await conversation()
  const current = await agentConversations().findOne({ sessionId: 'chat' })

  await queueOwnSessionConfig(current!, { model: 'haiku', effort: 'low' }, SELF_PICK)
  const stored = await agentConversations().findOne({ sessionId: 'chat' })

  expect((stored?.claudeCodePreview as QueuedAttachment | undefined)?.pendingSessionConfig).toEqual(
    {
      model: 'haiku',
      effort: 'low',
    },
  )
  expect(stored).not.toHaveProperty('pendingSessionConfig')
  // The chip shows the pick at once, so the history records it now, as the conversation's own.
  expect(stored?.settingsHistory?.at(-1)).toMatchObject({
    actorId: 'owner',
    agentSessionId: 'chat',
    via: 'update_thread',
  })
})

test('a manual model choice supersedes only the queued pick it replaces', async () => {
  await conversation(undefined, { model: 'haiku', effort: 'low' })
  let currentModel = 'opus'
  const options = () => [{ ...afterReply[0], currentValue: currentModel }, ...afterReply.slice(1)]
  const writes: string[][] = []
  const client = {
    initialize: async () => ({}),
    close: () => {},
    getSessionConfigOptions: async () => ({ configOptions: options() }),
    setSessionConfigOption: async (_id: string, configId: string, value: string) => {
      writes.push([configId, value])
      currentModel = value

      return { configOptions: options() }
    },
  } as unknown as OpenAbAcpClient
  const connect = spyOn(OpenAbAcpClient, 'connect').mockResolvedValue(client)

  try {
    const current = await agentConversations().findOne({ sessionId: 'chat' })
    const state = await conversationSessionConfig(
      current!,
      { configId: 'model', value: 'haiku' },
      'owner',
    )

    expect(writes).toEqual([['model', 'haiku']])
    expect(state.options.find((option) => option.kind === 'model')?.currentValue).toBe('haiku')
    expect(await queued()).toEqual({ effort: 'low' })
  } finally {
    connect.mockRestore()
  }
})

test('the next prompt confirms a queued model before its effort and clears both picks', async () => {
  await conversation(undefined, { model: 'haiku', effort: 'low' })
  const attachment = (await agentConversations().findOne({ sessionId: 'chat' }))!.claudeCodePreview!
  let currentModel = 'opus'
  let currentEffort = 'high'
  const options = () => [
    { ...afterReply[0], currentValue: currentModel },
    { ...afterReply[1], currentValue: currentEffort },
    afterReply[2],
  ]
  const writes: string[][] = []
  const client = {
    getSessionConfigOptions: async () => ({ configOptions: options() }),
    setSessionConfigOption: async (_id: string, configId: string, value: string) => {
      writes.push([configId, value])
      if (configId === 'model') currentModel = value
      if (configId === 'effort') currentEffort = value

      return { configOptions: options() }
    },
  }

  const applied = await applyPendingSessionConfig(client, 'chat', TEAM, attachment, SELF_PICK)

  expect(writes).toEqual([
    ['model', 'haiku'],
    ['effort', 'low'],
  ])
  expect(applied.pendingSessionConfig).toEqual({})
  expect(await queued()).toEqual({})
  expect(await chip()).toEqual([
    ['model', 'haiku'],
    ['effort', 'low'],
    ['fast', 'off'],
  ])
})

test('a queued setting the agent rejects is dropped so the prompt runs on confirmed settings', async () => {
  await conversation(undefined, { effort: 'maximum' })
  const attachment = (await agentConversations().findOne({ sessionId: 'chat' }))!.claudeCodePreview!
  const client = {
    getSessionConfigOptions: async () => ({ configOptions: afterReply }),
    setSessionConfigOption: async () => {
      throw new Error('must not write')
    },
  }

  const applied = await applyPendingSessionConfig(client, 'chat', TEAM, attachment, SELF_PICK)

  expect(applied.pendingSessionConfig).toEqual({})
  expect(await queued()).toEqual({})
})

test('a queued model the agent turns down is dropped so later prompts are not blocked', async () => {
  await conversation(undefined, { model: 'haiku' })
  const attachment = (await agentConversations().findOne({ sessionId: 'chat' }))!.claudeCodePreview!
  const client = {
    getSessionConfigOptions: () => Promise.resolve({ configOptions: afterReply }),
    setSessionConfigOption: () =>
      Promise.reject(
        new OpenAbRpcError('Agent could not confirm the configuration change', -32603),
      ),
  }

  const applied = await applyPendingSessionConfig(client, 'chat', TEAM, attachment, SELF_PICK)

  expect(applied.pendingSessionConfig).toEqual({})
  expect(await queued()).toEqual({})
})
