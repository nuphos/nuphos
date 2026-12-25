import { afterEach, beforeEach, expect, test } from 'bun:test'

import { installTurnRunner, resetTurnRunner } from '@/lib/agent/turn-runner'
import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useConversationRuntimeMove } from '@/lib/test/doubles/conversation-runtime-move'
import { useModels } from '@/lib/test/doubles/models'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota'
import type { AgentConversation } from '@/lib/agent/db'

const TEAM_ID = '69e989027ab63e8d6a0ffcb6'
const HOUR = 60 * 60_000

let list: string[]
let conversation: AgentConversation
let usedPercent: Record<string, number>
let offline: boolean
let offlineCode: string
let refusals: Record<string, string>
let moves: { to: string; reason?: string; claimed?: boolean }[]
let updates: Record<string, unknown>[]
let instances: RuntimeInstance[]
let listedFor: (string | undefined)[]
let quotaOf: Record<string, RuntimeQuota>
let continued: { actor?: string; sender?: string; source: string }[]

const instance = (id: string, extra: Partial<RuntimeInstance> = {}): RuntimeInstance => ({
  id,
  provider: 'claude-code',
  label: `Agent ${id}`,
  status: 'active',
  kind: 'development',
  createdAt: '',
  ...extra,
})
const computer = (id: string, extra: Partial<NonNullable<RuntimeInstance['local']>> = {}) =>
  instance(id, {
    kind: 'local',
    local: { ...({} as NonNullable<RuntimeInstance['local']>), ...extra },
  })
const quota = (runtimeId: string, used: number, resetsAt: string | null = null): RuntimeQuota => ({
  runtimeId,
  provider: 'claude-code',
  fetchedAt: '',
  available: true,
  windows: [{ id: 'five_hour', label: '5-hour', usedPercent: used, resetsAt }],
})

// Each listed agent is the fallback of the one before it, starting from the conversation's.
useModels({
  teamRuntimeFallbacks: () => ({
    find: () => ({
      toArray: async () =>
        list.map((fallbackRuntimeId, index) => ({
          runtimeId: index ? list[index - 1] : 'a',
          fallbackRuntimeId,
        })),
    }),
  }),
})
useAgentDb({
  getConversationBySessionId: async () => conversation,
  agentMessages: () => ({ findOne: async () => null, find: () => ({ toArray: async () => [] }) }),
  agentConversations: () => ({
    updateOne: async (_filter: unknown, update: Record<string, unknown>) => {
      updates.push(update)
    },
  }),
})
useRuntimeCatalog({
  listRuntimeInstances: async (_teamId: string, userId?: string) => {
    listedFor.push(userId)

    return instances
  },
  listRuntimeQuotas: async (instances: RuntimeInstance[]) =>
    instances.map((entry) => quotaOf[entry.id] ?? quota(entry.id, usedPercent[entry.id] ?? 0)),
})
useConversationChatRoute({
  resolveConversationChatRuntime: async () => {
    if (offline) throw new AppError(503, offlineCode, 'Offline')

    return {}
  },
})
useConversationRuntimeMove({
  moveConversationRuntime: async (
    _conversation: AgentConversation,
    to: string,
    _userId: string,
    options: { reason?: string; claimed?: boolean } = {},
  ) => {
    if (refusals[to]) throw new AppError(409, refusals[to], `${to} refused`)
    moves.push({ to, ...options })
    conversation = { ...conversation, runtimeId: to }

    return {}
  },
})

const { fallBackAfterFailure, fallBackBeforeTurn, lowOnUsage, runtimeFailed } =
  await import('./runtime-fallback')
const { OpenAbRpcError } = await import('./openab-acp-errors')

beforeEach(() => {
  list = ['b', 'c']
  usedPercent = {}
  offline = false
  offlineCode = 'runtime_offline'
  instances = ['a', 'b', 'c'].map((id) => instance(id))
  refusals = {}
  listedFor = []
  quotaOf = {}
  moves = []
  updates = []
  continued = []
  installTurnRunner({
    claimAgentRunOrEnqueue: async ({ message }) => {
      continued.push({
        actor: message.actorUserId,
        sender: message.metadata?.sender.id,
        source: message.source,
      })

      return { mode: 'queued' }
    },
  })
  conversation = {
    sessionId: 'session',
    userId: 'owner',
    teamId: TEAM_ID,
    runtimeId: 'a',
  } as AgentConversation
})

afterEach(resetTurnRunner)

const stops = () =>
  updates.flatMap((update) => {
    const push = update.$push as { timelineEvents?: { $each: unknown[] } } | undefined

    return push?.timelineEvents?.$each ?? []
  })

test('a window under 10% counts as low unless it resets within 30 minutes', () => {
  const now = Date.parse('2026-10-29T00:00:00Z')

  expect(lowOnUsage(quota('a', 95, '2026-10-29T03:00:00Z'), now)).toBe(true)
  expect(lowOnUsage(quota('a', 95, '2026-10-29T00:10:00Z'), now)).toBe(false)
  expect(lowOnUsage(quota('a', 85), now)).toBe(false)
  expect(lowOnUsage({ ...quota('a', 100), available: false }, now)).toBe(false)
})

test('without a fallback list nothing is checked or moved', async () => {
  list = []
  offline = true

  expect(await fallBackBeforeTurn(conversation, 'owner')).toBe(conversation)
  expect(moves).toEqual([])
})

test('a healthy agent with usage left keeps the conversation', async () => {
  expect(await fallBackBeforeTurn(conversation, 'owner')).toBe(conversation)
  expect(moves).toEqual([])
})

test('an agent low on usage moves to the first listed agent that is not', async () => {
  usedPercent = { a: 95, b: 99 }

  const moved = await fallBackBeforeTurn(conversation, 'owner', true)

  expect(moved?.runtimeId).toBe('c')
  expect(moves).toEqual([{ to: 'c', reason: 'quota', claimed: true }])
  expect(stops()).toEqual([])
})

// Antigravity agents `a` and `b`, `spent` with no Claude & GPT usage left but Gemini to spare.
const antigravity = (model: string, spent: string) => {
  instances = ['a', 'b'].map((id) => instance(id, { provider: 'antigravity' }))
  list = ['b']
  quotaOf = {
    [spent]: {
      ...quota(spent, 0),
      provider: 'antigravity',
      windows: [
        { id: 'gemini-weekly', label: '', usedPercent: 20, resetsAt: null },
        { id: '3p-weekly', label: '', usedPercent: 100, resetsAt: null },
      ],
    },
  }
  conversation = {
    ...conversation,
    agentRuntime: 'antigravity',
    initialSessionConfig: { model },
  }
}

test('a Gemini conversation stays when only the Claude & GPT quota is used up', async () => {
  antigravity('gemini-3-pro', 'a')

  expect(await fallBackBeforeTurn(conversation, 'owner')).toBe(conversation)
  expect(moves).toEqual([])
})

test('a Claude conversation moves when the Claude & GPT quota is used up', async () => {
  antigravity('claude-sonnet-4-6', 'a')

  expect((await fallBackBeforeTurn(conversation, 'owner'))?.runtimeId).toBe('b')
})

test('a Gemini conversation can fall back to an agent with only Gemini usage left', async () => {
  antigravity('gemini-3-pro', 'b')
  offline = true

  expect((await fallBackBeforeTurn(conversation, 'owner'))?.runtimeId).toBe('b')
})

test('another provider’s model says nothing about which Antigravity windows will be used', async () => {
  antigravity('claude-sonnet-4-6', 'b')
  instances = [instance('a'), instance('b', { provider: 'antigravity' })]
  conversation = { ...conversation, agentRuntime: 'claude-code' }
  offline = true

  expect(await fallBackBeforeTurn(conversation, 'owner')).toBe(conversation)
})

test('an unreachable agent moves, passing over agents the move refuses', async () => {
  offline = true
  refusals = { b: 'runtime_offline' }

  expect((await fallBackBeforeTurn(conversation, 'owner'))?.runtimeId).toBe('c')
  expect(moves).toEqual([{ to: 'c', reason: 'offline', claimed: false }])
})

test('a busy conversation stays put without a stop notice', async () => {
  offline = true
  refusals = { b: 'conversation_busy' }

  expect(await fallBackBeforeTurn(conversation, 'owner')).toBe(conversation)
  expect(moves).toEqual([])
  expect(stops()).toEqual([])
})

test('a failed turn records its agent and moves on down the list', async () => {
  await fallBackAfterFailure(
    'session',
    new AppError(503, 'claude_code_runtime_unavailable', ''),
    'owner',
  )

  expect(moves).toEqual([{ to: 'b', reason: 'failure', claimed: true }])
  expect(updates[0]).toMatchObject({ $set: { runtimeFallback: { failed: ['a'] } } })
})

test('the owner’s failed turn goes on by itself on the agent it moved to', async () => {
  await fallBackAfterFailure('session', new AppError(503, 'runtime_offline', ''), 'owner')

  await Bun.sleep(10)
  expect(moves.map((move) => move.to)).toEqual(['b'])
  expect(continued).toEqual([
    { actor: 'owner', sender: 'nuphos:fallback', source: 'agent.resource' },
  ])
})

test('a teammate’s failed turn moves but waits for them to send again', async () => {
  await fallBackAfterFailure('session', new AppError(503, 'runtime_offline', ''), 'teammate')

  await Bun.sleep(10)
  expect(moves.map((move) => move.to)).toEqual(['b'])
  expect(continued).toEqual([])
})

test('nothing goes on when no agent could take the conversation', async () => {
  list = []

  await fallBackAfterFailure('session', new AppError(503, 'runtime_offline', ''), 'owner')

  await Bun.sleep(10)
  expect(continued).toEqual([])
})

test('agents that failed within the hour are skipped, and the stop says why', async () => {
  conversation = { ...conversation, runtimeFallback: { failed: ['b'], at: new Date() } }
  usedPercent = { c: 99 }

  await fallBackAfterFailure('session', new AppError(503, 'runtime_offline', ''), 'owner')

  expect(moves).toEqual([])
  expect(stops()).toMatchObject([
    {
      kind: 'runtime_fallback_stopped',
      skipped: [
        { label: 'Agent b', reason: 'failed recently' },
        { label: 'Agent c', reason: 'low on usage' },
      ],
    },
  ])
})

test('a failure older than an hour no longer blocks that agent', async () => {
  conversation = {
    ...conversation,
    runtimeFallback: { failed: ['b'], at: new Date(Date.now() - 2 * HOUR) },
  }

  await fallBackAfterFailure('session', new AppError(503, 'runtime_offline', ''), 'owner')

  expect(moves.map((move) => move.to)).toEqual(['b'])
})

test('a failure that is not the agent’s does not move the conversation', async () => {
  await fallBackAfterFailure('session', new Error('The model refused'), 'owner')

  expect(moves).toEqual([])
  expect(updates).toEqual([])
})

test('a model its endpoint does not serve moves the conversation on down the list', async () => {
  await fallBackAfterFailure(
    'session',
    new Error('Error code: 404 - model_not_found: The model `gpt-9` does not exist'),
    'owner',
  )

  expect(moves).toEqual([{ to: 'b', reason: 'failure', claimed: true }])
})

test('a teammate’s turn falls back to a team agent or the team’s computer, never a person’s', async () => {
  usedPercent = { a: 95 }
  instances = [
    instance('a', { kind: 'development' }),
    computer('b'),
    computer('c', { shared: { level: 'full' } }),
    computer('d', { box: { provider: 'instabox' } as never }),
  ]
  list = ['b', 'c', 'd']

  expect((await fallBackBeforeTurn(conversation, 'teammate'))?.runtimeId).toBe('d')
  expect(moves.map((move) => move.to)).toEqual(['d'])
  // The agents the teammate may use, not the owner's.
  expect(listedFor).toContain('teammate')
})

test('a teammate’s turn falls back to a team runtime when theirs is out of usage', async () => {
  usedPercent = { a: 95 }
  instances = [instance('a', { kind: 'development' }), instance('b', { kind: 'development' })]
  list = ['b']

  expect((await fallBackBeforeTurn(conversation, 'teammate'))?.runtimeId).toBe('b')
})

test('the owner falls back to their own computer, but not to a teammate’s shared one', async () => {
  offline = true
  instances = [instance('a'), computer('b', { shared: { level: 'full' } }), computer('c')]

  expect((await fallBackBeforeTurn(conversation, 'owner'))?.runtimeId).toBe('c')
})

test('an asleep Box is woken by the turn rather than left behind', async () => {
  offline = true
  instances = [computer('a', { box: { provider: 'instabox' } as never }), instance('b')]

  expect(await fallBackBeforeTurn(conversation, 'owner')).toBe(conversation)
  await fallBackAfterFailure('session', new AppError(503, 'runtime_offline', ''), 'owner')
  expect(moves).toEqual([])
})

test('an agent that is still starting is waited for, not moved away from', async () => {
  offline = true
  offlineCode = 'claude_code_runtime_starting'

  expect(await fallBackBeforeTurn(conversation, 'owner')).toBe(conversation)
  expect(moves).toEqual([])
})

test('two agents that are each other’s fallback hand the conversation back and forth', async () => {
  offline = true
  list = ['b', 'a']

  const moved = await fallBackBeforeTurn(conversation, 'owner')

  expect(moved?.runtimeId).toBe('b')
  expect((await fallBackBeforeTurn(moved, 'owner'))?.runtimeId).toBe('a')
  expect(moves.map((move) => move.to)).toEqual(['b', 'a'])
})

test('a Codex usage limit counts as the agent failing, so the turn can fall back', () => {
  expect(
    runtimeFailed(
      new OpenAbRpcError(
        '**Internal Error** (code: -32603)\nInternal error\n> You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 5:12 PM.',
        -32603,
        { code: -32603, message: 'Internal error' },
      ),
    ),
  ).toBe(true)
})

test('Claude Code on a model its endpoint does not serve counts as the agent failing', () => {
  const message =
    "Internal error: There's an issue with the selected model (claude-e2e-retired). It may not exist or you may not have access to it."

  expect(
    runtimeFailed(
      new OpenAbRpcError(
        `**Internal Error** (code: -32603)\n${message}\n> {"errorKind":"model_not_found"}`,
        -32603,
        { code: -32603, message },
      ),
    ),
  ).toBe(true)
})
