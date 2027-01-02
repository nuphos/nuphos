import { afterEach, beforeEach, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useBoxWake } from '@/lib/test/doubles/box-wake'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useConversationRuntimeMove } from '@/lib/test/doubles/conversation-runtime-move'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'
import { useRedis } from '@/lib/test/doubles/redis'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { AppError } from '@/lib/errors'

import {
  buildPendingUserMessage,
  clearPendingUserMessages,
  enqueuePendingUserMessage,
  listPendingUserMessages,
} from './pending-messages'
import { startQueuedTurn } from './queued-turn'
import { installTurnRunner, resetTurnRunner } from './turn-runner'

import type { AgentConversation } from './db'

const OWNER = 'owner'
const SESSION = 'fallback-queue-session'
const TEAM_ID = '69e989027ab63e8d6a0ffcb6'

let conversation: AgentConversation
let refused: boolean
// Whether the status read says `a` is away; if not, only the launch finds out.
let detached: boolean
const launchedOn: (string | undefined)[] = []
const kept: unknown[] = []

// Agent `a` is out of reach; `b` is its fallback.
useRedis({ withRedis: async () => null, claimRun: async () => true })
useIdentity({
  getTeamMembership: async (userId) => (userId === 'other' ? null : ({ role: 'MEMBER' } as never)),
})
useBoxWake({ wakeOfflineBox: async () => false })
useSessionExecutionState({
  conversationExecutionState: async (target) =>
    detached && target.runtimeId === 'a'
      ? { state: 'disconnected' }
      : { schemaVersion: 2, state: 'idle', actions: { send: true } },
})
useModels({
  teamRuntimeFallbacks: () => ({
    find: () => ({ toArray: async () => [{ runtimeId: 'a', fallbackRuntimeId: 'b' }] }),
  }),
})
useAgentDb({
  agentMessages: () => ({ findOne: async () => null, find: () => ({ toArray: async () => [] }) }),
  agentConversations: () => ({ updateOne: async () => {} }),
  getConversationBySessionId: async () => conversation,
  getConversationWithMessages: async () => ({ conversation, messages: [] }),
  appendConversationMessages: async (args) => {
    kept.push(args.messages)

    return true
  },
})
useRuntimeCatalog({
  listRuntimeInstances: async () =>
    ['a', 'b'].map((id) => ({
      id,
      provider: 'claude-code' as const,
      label: `Agent ${id}`,
      status: 'active' as const,
      kind: 'development' as const,
      createdAt: '',
    })),
  listRuntimeQuotas: async () => [],
})
useConversationChatRoute({
  resolveConversationChatRuntime: async (_teamId, target) => {
    if (target?.runtimeId === 'a') throw new AppError(409, 'runtime_offline', 'Offline')

    return {} as never
  },
})
useConversationRuntimeMove({
  moveConversationRuntime: async (_conversation, to) => {
    if (refused) throw new AppError(409, 'runtime_offline', 'Offline')
    conversation = { ...conversation, runtimeId: to }

    return {} as never
  },
})

/** A person's send that has waited on its computer past the grace. */
const outwaited = (actorUserId = OWNER) => ({
  ...buildPendingUserMessage({ renderedText: 'fix it', source: 'app', actorUserId }),
  chat: {
    streamId: 'stream',
    message: {
      id: 'ui',
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'fix it' }],
    },
    locale: 'en',
    localTools: true,
  },
  attempts: 1,
  offlineSince: new Date(Date.now() - 61_000).toISOString(),
})

beforeEach(() => {
  refused = false
  detached = true
  launchedOn.length = 0
  kept.length = 0
  conversation = {
    sessionId: SESSION,
    userId: OWNER,
    teamId: TEAM_ID,
    runtimeId: 'a',
    claudeCodePreview: {},
  } as AgentConversation
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    launchQueuedChatTurn: async (target) => {
      if (target.runtimeId === 'a') throw new AppError(409, 'runtime_offline', 'Offline')
      launchedOn.push(target.runtimeId)
      await clearPendingUserMessages(OWNER, SESSION)
    },
  })
})
afterEach(async () => {
  resetTurnRunner()
  await clearPendingUserMessages(OWNER, SESSION)
})

test.each([
  ['its status read', true],
  ['its launch', false],
])('a send given up on by %s past the grace runs on the fallback agent', async (_, readFails) => {
  detached = readFails
  await enqueuePendingUserMessage(OWNER, SESSION, outwaited())
  await startQueuedTurn(OWNER, SESSION)

  // Moved, and still waiting with no notice: the new agent gets its own grace.
  const [head] = await listPendingUserMessages(OWNER, SESSION)

  expect(conversation.runtimeId).toBe('b')
  expect(head?.offlineSince).toBeUndefined()
  expect(kept).toEqual([])
  expect(launchedOn).toEqual([])

  await startQueuedTurn(OWNER, SESSION)
  expect(launchedOn).toEqual(['b'])
  expect(await listPendingUserMessages(OWNER, SESSION)).toEqual([])
})

test('with no fallback that will take it, the sender is told it was not sent', async () => {
  refused = true
  await enqueuePendingUserMessage(OWNER, SESSION, outwaited())
  await startQueuedTurn(OWNER, SESSION)

  expect(launchedOn).toEqual([])
  expect(await listPendingUserMessages(OWNER, SESSION)).toEqual([])
  expect(JSON.stringify(kept)).toContain('was not sent')
})

test('a waiting send that would not be launched leaves the conversation on its agent', async () => {
  await enqueuePendingUserMessage(OWNER, SESSION, outwaited('other'))
  await startQueuedTurn(OWNER, SESSION)

  expect(conversation.runtimeId).toBe('a')
  expect(launchedOn).toEqual([])
  expect(await listPendingUserMessages(OWNER, SESSION)).toEqual([])
  expect(JSON.stringify(kept)).toContain('was not sent')
})

test('after a long lookup wait, a detached runtime still gets its own grace', async () => {
  const uncheckedSince = new Date(Date.now() - 10 * 60_000).toISOString()

  await enqueuePendingUserMessage(OWNER, SESSION, {
    ...buildPendingUserMessage({
      renderedText: 'wake',
      source: 'agent.resource',
      actorUserId: OWNER,
    }),
    uncheckedSince,
  })
  await startQueuedTurn(OWNER, SESSION)
  const [head] = await listPendingUserMessages(OWNER, SESSION)

  expect(head?.offlineSince).toBeString()
  expect(head?.uncheckedSince).toBe(uncheckedSince)
  expect(kept).toEqual([])
})
