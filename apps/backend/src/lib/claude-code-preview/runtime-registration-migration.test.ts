import { beforeEach, describe, expect, test } from 'bun:test'

import { deviceAccessDeps } from '@/lib/agent/devices/box-access'
import { localRuntimeId, parseLocalRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { createMemoryPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useDb } from '@/lib/test/doubles/db'
import { useLocalRuntimePresence } from '@/lib/test/doubles/local-runtime-presence'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { resolveConversationChatRuntime } from './conversation-chat-route'
import { removeRegisteredRuntimes } from './runtime-registration-migration'

import type { AgentConversation } from '@/lib/agent/db/shared'

const TEAM = 'team'
const URL = 'wss://runtime.example/acp'
const localId = localRuntimeId({ userId: 'owner', deviceId: 'mac-1', provider: 'claude-code' })
const computer = {
  userId: 'owner',
  deviceId: 'mac-1',
  label: 'MacBook',
  platform: 'darwin',
  allowLocalExec: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}
let memory = portabilityDb()
let presence = createMemoryPresenceStore()

useDb({ db: () => memory })
useLocalRuntimePresence({ runtimePresenceStore: () => presence })
useAgentDeviceStore({
  listAgentDevicesForUser: (userId) => Promise.resolve(userId === 'owner' ? [computer] : []),
  getAgentDevice: (userId, deviceId) =>
    Promise.resolve(userId === 'owner' && deviceId === 'mac-1' ? computer : null),
  listTeamBoxes: () => Promise.resolve([]),
  isActiveTeamMember: (_userId, teamId) => Promise.resolve(teamId === TEAM),
})

const runtime = (_id: string, extra: Record<string, unknown> = {}) => ({
  _id,
  teamId: TEAM,
  url: `wss://${_id}.example/acp`,
  status: 'active',
  createdByUserId: 'owner',
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...extra,
})
const conversation = (sessionId: string, extra: Record<string, unknown>) => ({
  sessionId,
  userId: 'owner',
  teamId: TEAM,
  title: 'Chat',
  firstMessage: 'Hi',
  messageCount: 2,
  createdAt: new Date(),
  lastActiveAt: new Date(),
  ...extra,
})
const stored = (sessionId: string) =>
  memory.rows('agent_conversations').find((row) => row.sessionId === sessionId)!
const turn = () =>
  resolveConversationChatRuntime(TEAM, stored('by-id') as unknown as AgentConversation, {
    userId: 'owner',
  })

beforeEach(async () => {
  Object.assign(deviceAccessDeps, {
    getDevice: (userId: string) => Promise.resolve(userId === 'owner' ? computer : null),
    listDevices: (userId: string) => Promise.resolve(userId === 'owner' ? [computer] : []),
    listBoxes: () => Promise.resolve([]),
    listGranted: () => Promise.resolve([]),
    findGranted: () => Promise.resolve([]),
    role: () => Promise.resolve(null),
  })
  memory = portabilityDb()
  presence = createMemoryPresenceStore()
  await presence.claim('owner', 'mac-1', 'c1')
  await presence.put('owner', 'mac-1', {
    conn: 'c1',
    seenAt: Date.now(),
    status: {
      agents: {
        'claude-code': {
          cli: { installed: true, loggedIn: true },
          models: {
            models: [{ id: 'opus', name: 'Opus' }],
            defaultModel: 'opus',
            controls: { opus: { effort: [], fast: [] } },
          },
        },
      },
    },
  })
  memory
    .rows('claude_code_runtimes')
    .push(runtime('registered', { url: URL }), runtime('joined', { device: {} }))
  memory
    .rows('team_runtime_fallbacks')
    .push(
      { teamId: TEAM, runtimeId: 'registered', fallbackRuntimeId: 'joined' },
      { teamId: TEAM, runtimeId: 'joined', fallbackRuntimeId: 'registered' },
      { teamId: TEAM, runtimeId: 'joined', fallbackRuntimeId: 'other' },
    )
  memory.rows('agent_conversations').push(
    conversation('by-id', {
      agentRuntime: 'claude-code',
      runtimeId: 'registered',
      runtimeLabel: 'Registered',
    }),
    conversation('by-url', {
      agentRuntime: 'claude-code',
      claudeCodePreview: { openabSessionId: 's', runtimeUrl: URL },
    }),
    conversation('elsewhere', { agentRuntime: 'claude-code', runtimeId: localId }),
  )
})

describe('removing registered runtimes', () => {
  test('deletes them with their fallbacks, and keeps what joined as a computer', async () => {
    await removeRegisteredRuntimes()
    expect(memory.rows('claude_code_runtimes').map((row) => row._id)).toEqual(['joined'])
    expect(memory.rows('team_runtime_fallbacks')).toEqual([
      { teamId: TEAM, runtimeId: 'joined', fallbackRuntimeId: 'other' },
    ])
  })

  test('unpins the conversations that ran on one, and no others', async () => {
    await removeRegisteredRuntimes()

    for (const id of ['by-id', 'by-url'])
      expect(Object.keys(stored(id)).filter((key) => /runtime|Preview/u.test(key))).toEqual([])
    expect(stored('elsewhere')).toMatchObject({ agentRuntime: 'claude-code', runtimeId: localId })
  })

  test('reports what it removed, and a second pass reports nothing', async () => {
    const first = await removeRegisteredRuntimes()

    expect(first.runtimes.map((runtime) => runtime.id)).toEqual(['registered'])
    expect(first).toMatchObject({ unpinnedConversations: 2, deletedFallbacks: 2 })
    expect(await removeRegisteredRuntimes()).toEqual({
      runtimes: [],
      unpinnedConversations: 0,
      deletedFallbacks: 0,
    })
  })

  test('a dry run reports the same counts and writes nothing', async () => {
    const before = structuredClone({
      runtimes: memory.rows('claude_code_runtimes'),
      fallbacks: memory.rows('team_runtime_fallbacks'),
      conversations: memory.rows('agent_conversations'),
    })
    const report = await removeRegisteredRuntimes({ dryRun: true })

    expect(report).toMatchObject({ unpinnedConversations: 2, deletedFallbacks: 2 })
    expect({
      runtimes: memory.rows('claude_code_runtimes'),
      fallbacks: memory.rows('team_runtime_fallbacks'),
      conversations: memory.rows('agent_conversations'),
    }).toEqual(before)
  })

  test('is idempotent', async () => {
    await removeRegisteredRuntimes()
    const after = structuredClone(memory.rows('agent_conversations'))

    await removeRegisteredRuntimes()
    expect(memory.rows('agent_conversations')).toEqual(after)
  })

  test('finishes a pass that stopped after unpinning', async () => {
    const rows = memory.rows('agent_conversations')

    for (const id of ['by-id', 'by-url']) {
      const row = stored(id)

      for (const key of ['agentRuntime', 'runtimeId', 'runtimeLabel', 'claudeCodePreview'])
        Reflect.deleteProperty(row, key)
    }
    await removeRegisteredRuntimes()
    expect(rows).toHaveLength(3)
    expect(memory.rows('claude_code_runtimes').map((row) => row._id)).toEqual(['joined'])
    expect(memory.rows('team_runtime_fallbacks')).toHaveLength(1)
  })

  test('leaves what pins to a joined computer at the same address, and other teams’ addresses', async () => {
    memory
      .rows('claude_code_runtimes')
      .push(runtime('rejoined', { device: {}, url: 'wss://same.example/acp' }))
    memory.rows('claude_code_runtimes').push(runtime('same-url', { url: 'wss://same.example/acp' }))
    memory.rows('agent_conversations').push(
      conversation('on-kept', {
        agentRuntime: 'claude-code',
        claudeCodePreview: { openabSessionId: 's', runtimeUrl: 'wss://same.example/acp' },
      }),
      conversation('other-team', {
        teamId: 'other-team',
        agentRuntime: 'claude-code',
        claudeCodePreview: { openabSessionId: 's', runtimeUrl: URL },
      }),
    )
    await removeRegisteredRuntimes()
    expect(stored('on-kept').claudeCodePreview).toBeDefined()
    expect(stored('other-team').claudeCodePreview).toBeDefined()
    expect(stored('by-url').claudeCodePreview).toBeUndefined()
  })

  test('unpins a registered address even when another team has a joined computer there', async () => {
    memory
      .rows('claude_code_runtimes')
      .push(runtime('theirs', { teamId: 'other-team', device: {}, url: URL }))
    await removeRegisteredRuntimes()
    expect(stored('by-url').claudeCodePreview).toBeUndefined()
  })
})

describe('a conversation whose registered runtime was removed', () => {
  test('would be left pinned to nothing by deleting the rows alone', async () => {
    memory.rows('claude_code_runtimes').splice(0, 2)
    await expect(turn()).rejects.toThrow()
  })

  test('falls back to its owner’s agent instead of a missing runtime', async () => {
    // The owner's computer is the only agent that stays, so it is the one the fallback finds.
    memory.rows('claude_code_runtimes').splice(1, 1)
    await removeRegisteredRuntimes()
    const { endpoint, runtimeId } = await turn()

    expect(runtimeId).toBe(localId)
    expect(parseLocalRuntimeUrl(endpoint.url)).toMatchObject({ userId: 'owner', teamId: TEAM })
    expect(stored('by-id').runtimeId).toBe(localId)
  })
})
