import { afterAll, beforeEach, expect, test } from 'bun:test'

import { claimAgentRunForSession } from '@/lib/agent/run-admission'
import { installQueuedTurnStarter } from '@/lib/agent/session-released'
import { AppError } from '@/lib/errors'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useModels } from '@/lib/test/doubles/models'
import { usePendingQueue } from '@/lib/test/doubles/pending-queue'
import { useRedis } from '@/lib/test/doubles/redis'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { useRuntimeModels } from '@/lib/test/doubles/runtime-models'
import { useRunCancel } from '@/lib/test/doubles/run-cancel'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { sessionsByConversation } from './agent-chat-registry'
import { moveConversationRuntime } from './conversation-runtime-move'
import { fallBackBeforeTurn } from './runtime-fallback'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeModelCatalog } from './runtime-models'
import type { TeamSession } from './team-openab-runtime'
import type { AgentConversation } from '@/lib/agent/db/shared'

let memory = portabilityDb()
let busy = false
let stopped: string[] = []
let onStop: (() => void) | null = null
let target: RuntimeInstance
let targetGone = false
let conversation: AgentConversation
const allModels = ['old-agent-model', 'chosen-model', 'latest-model']
let destinationModels: string[] | null = allModels
// What the destination reports running when nothing is picked; none by default.
let destinationDefaults: { modelId: string; defaultEffort?: string } = { modelId: 'default' }

useRuntimeModels({
  runtimeModelCatalog: async (): Promise<RuntimeModelCatalog> => {
    if (!destinationModels) throw new Error('catalog unreachable')

    return {
      models: destinationModels.map((id) => ({ id, name: id })),
      controls: {
        ...destinationDefaults,
        effort: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
        ],
        fast: [],
      },
    }
  },
})

// Writes take a round trip, as Mongo's do, where a test asks for it, or fail.
let writeMs = 0
let writesFail = false

useDb({
  db: () => ({
    ...memory,
    collection: (name: string) => {
      const collection = memory.collection(name)

      return {
        ...collection,
        updateOne: async (...args: Parameters<typeof collection.updateOne>) => {
          await new Promise((resolve) => setTimeout(resolve, writeMs))
          if (writesFail) throw new Error('Mongo unavailable')

          return collection.updateOne(...args)
        },
      }
    },
  }),
})
useRedis({ redisEnabled: () => true })
useAgentRunStore({
  getActiveAgentRunForSession: async () => (busy ? { streamId: 'active' } : null),
  reserveActiveAgentRunForSession: async () => async () => {},
})
// The turn ends once Stop reaches it, which lets the move claim the session.
useRunCancel({
  stopConversationTurn: async ({ sessionId }) => {
    stopped.push(sessionId)
    busy = false
    onStop?.()

    return 'requested'
  },
})
// A queued message, which claims the session the moment a release starts it.
let queuedClaim: ((outcome: string) => void) | null = null

// Only this conversation has one: a retry an earlier suite left waiting fires here
// for its own session, and would answer while this session is still held.
usePendingQueue({
  hasQueuedTranscriptMessage: async (_userId, sessionId) =>
    sessionId === 'conversation' && Boolean(queuedClaim),
})
installQueuedTurnStarter(async (userId, sessionId) => {
  const release = await claimAgentRunForSession(userId, sessionId).catch(
    (error: unknown) => (error as { code?: string }).code,
  )

  if (typeof release === 'function') release()
  queuedClaim?.(typeof release === 'function' ? 'claimed' : String(release))
  queuedClaim = null
})
// The starter is module state: left installed, it would claim and release a later
// suite's real queue, and each release would start it again.
afterAll(() => installQueuedTurnStarter(null))
const developmentRuntimeEndpoint = () => ({
  runtimeId: 'new',
  url: 'wss://new/acp',
  authKey: 'private',
})

const requireTarget = async () => {
  if (targetGone) throw new AppError(404, 'runtime_not_found', 'The agent is gone')

  return target
}

useRuntimeCatalog({
  requireRuntimeInstance: requireTarget,
  developmentRuntimeEndpoint,
})
beforeEach(() => {
  memory = portabilityDb()
  busy = false
  stopped = []
  onStop = null
  queuedClaim = null
  writeMs = 0
  writesFail = false
  destinationModels = allModels
  destinationDefaults = { modelId: 'default' }
  targetGone = false
  target = {
    id: 'new',
    provider: 'claude-code',
    label: 'New runtime',
    status: 'active',
    kind: 'development',
    createdAt: '',
  }
  conversation = {
    sessionId: 'conversation',
    userId: 'owner',
    teamId: 'team',
    title: 'Keep title',
    firstMessage: 'Keep history',
    messageCount: 42,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    agentRuntime: 'claude-code',
    runtimeId: 'old',
    runtimeLabel: 'Old runtime',
    claudeCodePreview: {
      runtimeUrl: 'wss://old/acp',
      openabSessionId: 'native-old',
      runtimeDefaults: { effort: 'high' },
    },
    initialSessionConfig: { model: 'old-agent-model' },
  }
  memory.rows('agent_conversations').push(conversation)
})
test('moves the same conversation and keeps history and settings', async () => {
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation).toMatchObject({
    sessionId: 'conversation',
    title: 'Keep title',
    messageCount: 42,
    userId: 'owner',
    teamId: 'team',
    runtimeId: 'new',
  })
  // The session goes with the old placement; the next prompt creates one on the
  // destination.
  expect(conversation.claudeCodePreview).toBeUndefined()
  expect(conversation.runtimeOperation).toBeUndefined()
})
test('a move ends the old session on the runtime it leaves', async () => {
  const closed: string[] = []
  let observing = true
  const key = 'team:conversation'

  sessionsByConversation.set(key, {
    openabSessionId: 'native-old',
    client: {
      closeSession: async (id: string) => {
        closed.push(id)
      },
    },
    stopObserving: () => {
      observing = false
    },
  } as unknown as TeamSession)
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(closed).toEqual(['native-old'])
  expect(observing).toBe(false)
  expect(sessionsByConversation.has(key)).toBe(false)
})
test('a runtime that cannot close the old session does not fail the move', async () => {
  sessionsByConversation.set('team:conversation', {
    openabSessionId: 'native-old',
    client: { closeSession: () => Promise.reject(new Error('runtime offline')) },
  } as unknown as TeamSession)
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.runtimeId).toBe('new')
  expect(sessionsByConversation.has('team:conversation')).toBe(false)
})
test('a move records where the conversation came from', async () => {
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.runtimeMigration).toMatchObject({ fromRuntimeId: 'old', toRuntimeId: 'new' })
  expect(conversation.previousRuntimeUrls).toEqual(['wss://old/acp'])
  expect(conversation.runtimeId).toBe('new')
  // What the session's history keeps, with the labels as they were at the move.
  expect(conversation.settingsHistory).toMatchObject([
    {
      actorId: 'owner',
      via: 'runtime_move',
      runtime: {
        from: { id: 'old', label: 'Old runtime' },
        to: { id: 'new', label: 'New runtime', provider: 'claude-code' },
      },
    },
  ])
  // Not in the capped timeline, which could evict it.
  expect(conversation.timelineEvents ?? []).toEqual([])
})
// Every home a conversation leaves is queued where it is, so a later move or an
// archive cannot make the sweep forget one (#5047).
test('a move queues the home it leaves and starts a new one on the destination', async () => {
  const earlier = { epoch: 1, runtimeId: 'elsewhere', provider: 'codex' as const }

  conversation.sessionHomeEpoch = 2
  conversation.archiveHomePendingEpochs = [earlier]
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')

  expect(conversation.sessionHomeEpoch).toBe(3)
  expect(conversation.archiveHomePendingEpochs).toEqual([
    earlier,
    { epoch: 2, runtimeId: 'old', provider: 'claude-code' },
  ])
})
test('a move during a turn stops it as Stop does, then moves', async () => {
  busy = true
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(stopped).toEqual(['conversation'])
  expect(conversation.runtimeId).toBe('new')
  expect(conversation.runtimeOperation).toBeUndefined()
})
test('a message queued behind a turn a failed move stopped runs as soon as the move lets go', async () => {
  const claimed = new Promise<string>((resolve) => {
    queuedClaim = resolve
  })

  writeMs = 20
  busy = true
  // The destination goes away once the turn is stopped, so the move fails after it.
  onStop = () => {
    targetGone = true
  }
  await expect(moveConversationRuntime({ ...conversation }, 'new', 'owner')).rejects.toMatchObject({
    code: 'runtime_not_found',
  })
  expect(await claimed).toBe('claimed')
  expect(conversation.runtimeId).toBe('old')
})
test('a failed move that cannot unlock still lets the session go', async () => {
  busy = true
  onStop = () => {
    targetGone = true
    writesFail = true
  }
  await expect(moveConversationRuntime({ ...conversation }, 'new', 'owner')).rejects.toThrow(
    'Mongo unavailable',
  )
  // The lock expires on its own; the run claim would be held until a restart.
  const release = await claimAgentRunForSession('owner', 'conversation', true)

  expect(release).toBeFunction()
  release?.()
})
test('a fallback leaves a running turn alone and the conversation where it is', async () => {
  busy = true
  await expect(
    moveConversationRuntime({ ...conversation }, 'new', 'owner', { reason: 'quota' }),
  ).rejects.toMatchObject({ code: 'conversation_busy' })
  expect(stopped).toEqual([])
  expect(conversation.runtimeId).toBe('old')
  expect(conversation.runtimeOperation).toBeUndefined()
})
test('only the owner moves the session; a participant, even a former manager, cannot', async () => {
  const shared = { ...conversation, participantIds: ['manager'], managerIds: ['manager'] }

  await expect(moveConversationRuntime(shared, 'new', 'manager')).rejects.toMatchObject({
    status: 403,
  })
  expect(conversation.runtimeId).toBe('old')
})
test('a group chat runs on no agent, so it is never moved onto one', async () => {
  Object.assign(conversation, { kind: 'channel' })

  await expect(moveConversationRuntime({ ...conversation }, 'new', 'owner')).rejects.toMatchObject({
    status: 409,
  })
  expect(conversation.runtimeId).toBe('old')
  expect(conversation.runtimeOperation).toBeUndefined()
})
test('readers and missing destinations are rejected', async () => {
  await expect(moveConversationRuntime(conversation, 'new', 'reader')).rejects.toMatchObject({
    status: 403,
  })
  targetGone = true
  await expect(moveConversationRuntime(conversation, 'new', 'owner')).rejects.toMatchObject({
    code: 'runtime_not_found',
  })
  expect(conversation.runtimeId).toBe('old')
})

test('history moves to the other agent type and leaves no session behind', async () => {
  // The transcript reaches the new inner session as plain text, so the
  // destination's type does not matter. The attachment must go: a session id
  // minted here is not in the destination runtime's namespace, and the first
  // prompt is what creates the real one.
  target.provider = 'codex'
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')

  expect(conversation.agentRuntime).toBe('codex')
  expect(conversation.runtimeId).toBe('new')
  expect(conversation.claudeCodePreview).toBeUndefined()
  // Picks were the old agent's; the destination's list starts fresh.
  expect(conversation.initialSessionConfig).toEqual({})
})

test('a move retains the old runtime without needing an online source', async () => {
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.previousRuntimeUrls).toEqual(['wss://old/acp'])
  expect(conversation.runtimeId).toBe('new')
})

test('a conversation on a retired Nuphos-hosted runtime moves to another agent', async () => {
  const sourceUrl = 'ws://openab-claude-old.openab-runtimes.svc:8080/acp'

  conversation.claudeCodePreview!.runtimeUrl = sourceUrl
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.runtimeId).toBe('new')
  expect(conversation.previousRuntimeUrls).toEqual([sourceUrl])
  expect(conversation.runtimeOperation).toBeUndefined()
})

test('a manually registered in-cluster source remains movable using history', async () => {
  conversation.claudeCodePreview!.runtimeUrl = 'ws://custom.other-ns.svc:1234/acp'
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.runtimeId).toBe('new')
})

useModels({
  teamRuntimeFallbacks: () => ({
    find: () => ({ toArray: async () => [{ runtimeId: 'old', fallbackRuntimeId: 'new' }] }),
  }),
})
useConversationChatRoute({ resolveConversationChatRuntime: async () => ({}) })
const runtimeCatalogOverride = useRuntimeCatalog({
  requireRuntimeInstance: requireTarget,
  developmentRuntimeEndpoint,
})

for (const automatic of [false, true]) {
  test(`explicit pick survives ${automatic ? 'automatic quota fallback' : 'manual same-provider move'}`, async () => {
    conversation.teamId = '000000000000000000000001'
    conversation.claudeCodePreview!.runtimeDefaults = { model: 'old-model', effort: 'low' }
    conversation.claudeCodePreview!.sessionConfig = [
      { id: 'model', kind: 'model', name: 'Model', currentValue: 'chosen-model', options: [] },
      { id: 'effort', kind: 'effort', name: 'Effort', currentValue: 'high', options: [] },
    ]
    if (automatic) {
      runtimeCatalogOverride({
        requireRuntimeInstance: requireTarget,
        developmentRuntimeEndpoint,
        listRuntimeInstances: async () => [{ ...target, id: 'old' }, target],
        listRuntimeQuotas: async () => [
          { runtimeId: 'old', available: true, windows: [{ usedPercent: 95, resetsAt: null }] },
        ],
      })
      await fallBackBeforeTurn({ ...conversation }, 'owner')
    } else await moveConversationRuntime({ ...conversation }, 'new', 'owner')
    expect(conversation.runtimeId).toBe('new')
    expect(conversation.claudeCodePreview).toBeUndefined()
    expect(conversation.initialSessionConfig).toEqual({ model: 'chosen-model', effort: 'high' })
    // A fallback is no one's move: the system's, with its reason.
    expect(conversation.settingsHistory).toMatchObject([
      automatic
        ? {
            actorId: 'system',
            via: 'runtime_fallback',
            reason: 'quota',
            runtime: { to: { id: 'new' } },
          }
        : { actorId: 'owner', via: 'runtime_move', runtime: { to: { id: 'new' } } },
    ])
    expect(conversation.settingsHistory?.[0]).not.toHaveProperty('model')
  })
}

test('an unstarted same-provider conversation keeps its explicit initial choices', async () => {
  delete conversation.claudeCodePreview
  conversation.initialSessionConfig = { model: 'chosen-model', effort: 'high' }
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.initialSessionConfig).toEqual({ model: 'chosen-model', effort: 'high' })
})
test('a same-provider move without a pick does not invent one', async () => {
  delete conversation.claudeCodePreview
  delete conversation.initialSessionConfig
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation).toMatchObject({ initialSessionConfig: {} })
})
test('a cross-provider move drops the old choices and stores the effort the destination runs', async () => {
  conversation.claudeCodePreview!.sessionConfig = [
    { id: 'model', kind: 'model', name: 'Model', currentValue: 'chosen-model', options: [] },
    { id: 'effort', kind: 'effort', name: 'Effort', currentValue: 'high', options: [] },
  ]
  destinationDefaults = { modelId: 'latest-model', defaultEffort: 'low' }
  target.provider = 'codex'
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  // Never "nothing": a Task with no stored effort runs on one nobody sees. The
  // model is left to the destination's default, which the picker names.
  expect(conversation.initialSessionConfig).toEqual({ effort: 'low' })
  expect(conversation.claudeCodePreview).toBeUndefined()
  // The other agent starts on its own defaults; the record says what was dropped.
  expect(conversation.settingsHistory).toMatchObject([
    {
      via: 'runtime_move',
      runtime: { from: { provider: 'claude-code' }, to: { provider: 'codex' } },
      model: { from: { value: 'chosen-model' } },
      effort: { from: { value: 'high' }, to: { value: 'low' } },
    },
  ])
  expect(conversation.settingsHistory?.[0]?.model).not.toHaveProperty('to')
})
test('a cross-provider move with an unreadable destination catalog stores no stale choices', async () => {
  destinationModels = null
  target.provider = 'codex'
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.initialSessionConfig).toBeUndefined()
  expect(conversation.claudeCodePreview).toBeUndefined()
})
test('an agent’s update_thread move names the agent and the person it acts for', async () => {
  await moveConversationRuntime({ ...conversation }, 'new', 'owner', {
    by: { actorId: 'owner', agentSessionId: 'manager', via: 'update_thread' },
  })
  expect(conversation.settingsHistory).toMatchObject([
    { actorId: 'owner', agentSessionId: 'manager', via: 'update_thread' },
  ])
})
test('a same-provider move keeps the model and stores the effort it will run on', async () => {
  delete conversation.claudeCodePreview
  conversation.initialSessionConfig = { model: 'chosen-model' }
  destinationDefaults = { modelId: 'chosen-model', defaultEffort: 'low' }
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.initialSessionConfig).toEqual({ model: 'chosen-model', effort: 'low' })
})

test('a choice saved after the move request was read is preserved from durable state', async () => {
  const requested = { ...conversation, claudeCodePreview: { ...conversation.claudeCodePreview! } }

  conversation.claudeCodePreview = {
    ...conversation.claudeCodePreview!,
    sessionConfig: [
      { id: 'model', kind: 'model', name: 'Model', currentValue: 'latest-model', options: [] },
      { id: 'effort', kind: 'effort', name: 'Effort', currentValue: 'high', options: [] },
    ],
  }
  await moveConversationRuntime(requested, 'new', 'owner')
  expect(conversation.initialSessionConfig).toEqual({ model: 'latest-model', effort: 'high' })
})

test('a model the destination does not offer is left behind; what it offers moves', async () => {
  delete conversation.claudeCodePreview
  conversation.initialSessionConfig = { model: 'chosen-model', effort: 'high' }
  destinationModels = ['latest-model']
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.initialSessionConfig).toEqual({ effort: 'high' })
  expect(conversation.settingsHistory?.[0]?.model).toEqual({ from: { value: 'chosen-model' } })
})
test('an unreadable destination catalog keeps the pick as it was', async () => {
  delete conversation.claudeCodePreview
  conversation.initialSessionConfig = { model: 'chosen-model', effort: 'high' }
  destinationModels = null
  await moveConversationRuntime({ ...conversation }, 'new', 'owner')
  expect(conversation.initialSessionConfig).toEqual({ model: 'chosen-model', effort: 'high' })
})
