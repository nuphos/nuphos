import { beforeEach, expect, test, setSystemTime } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useModels } from '@/lib/test/doubles/models'
import { usePosthog } from '@/lib/test/doubles/posthog'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota'
import type { AgentConversation } from '@/lib/agent/db'

const HOUR = 60 * 60_000

let events: { event: string; properties?: Record<string, unknown> }[]
let writes: Record<string, unknown>[]
let quotas: Record<string, RuntimeQuota>
let conversation: AgentConversation

const instance = (id: string): RuntimeInstance => ({
  id,
  provider: id === 'a' ? 'claude-code' : 'codex',
  label: id,
  status: 'active',
  kind: 'development',
  createdAt: '',
})
const weekly = (runtimeId: string, used: number, hours: number): RuntimeQuota => ({
  runtimeId,
  provider: 'codex',
  fetchedAt: '',
  available: true,
  windows: [
    { id: 'five_hour', label: '5-hour', hours: 5, usedPercent: 0, resetsAt: null },
    {
      id: 'seven_day',
      label: 'Weekly',
      hours: 168,
      usedPercent: used,
      resetsAt: new Date(Date.now() + hours * HOUR).toISOString(),
    },
  ],
})

useModels({
  teamRuntimeFallbacks: () => ({
    find: () => ({ toArray: async () => [{ runtimeId: 'a', fallbackRuntimeId: 'b' }] }),
  }),
})
useAgentDb({
  agentConversations: () => ({
    updateOne: async (_filter: unknown, update: Record<string, unknown>) => {
      writes.push(update)

      return { matchedCount: 1 }
    },
  }),
})
useRuntimeCatalog({
  listRuntimeInstances: async () => [instance('a'), instance('b')],
  listRuntimeQuotas: async (list: RuntimeInstance[]) => list.map((entry) => quotas[entry.id]!),
})
usePosthog({
  capture: (event, options) => {
    events.push({ event, properties: options?.properties })
  },
})

const { noteResetSuggestion, noteResetSwitch } = await import('./runtime-reset-suggestion')

beforeEach(() => {
  events = []
  writes = []
  quotas = { a: weekly('a', 40, 100), b: weekly('b', 20, 6) }
  conversation = {
    sessionId: 'session',
    userId: 'owner',
    teamId: '69e989027ab63e8d6a0ffcb6',
    runtimeId: 'a',
  } as AgentConversation
})

const suggest = async (userId = 'owner') => {
  noteResetSuggestion(conversation, userId)
  await Bun.sleep(5)
}

test('a fallback agent with much quota resetting soon is recorded, not moved to', async () => {
  await suggest()

  expect(events).toMatchObject([
    {
      event: 'use_before_reset_suggested',
      properties: { from_provider: 'claude-code', to_provider: 'codex', percent_left: 80 },
    },
  ])
  expect(writes).toMatchObject([{ $set: { resetSuggestion: { runtimeId: 'b' } } }])
})

test.each([
  ['little is left', () => weekly('b', 70, 6)],
  ['the reset is days away', () => weekly('b', 20, 60)],
  ['the reset is minutes away', () => weekly('b', 20, 0.2)],
  ['usage cannot be read', () => ({ ...weekly('b', 20, 6), available: false })],
])('nothing is recorded when %s', async (_name, quota) => {
  quotas.b = quota()
  await suggest()

  expect(events).toEqual([])
  expect(writes).toEqual([])
})

test('nothing is recorded when the current usage cannot be read or resets sooner', async () => {
  quotas.a = { ...weekly('a', 40, 100), available: false }
  await suggest()
  quotas.a = weekly('a', 40, 2)
  await suggest()

  expect(events).toEqual([])
})

test('an agent on the same account is not suggested', async () => {
  quotas.a = { ...quotas.a!, sharesQuotaWith: [{ runtimeId: 'b', label: 'b' }] }
  await suggest()

  expect(events).toEqual([])
})

test('a teammate’s message and an open suggestion record nothing', async () => {
  await suggest('teammate')
  conversation.resetSuggestion = {
    runtimeId: 'b',
    at: new Date(),
    until: new Date(Date.now() + HOUR),
  }
  await suggest()

  expect(events).toEqual([])
})

test.each([
  ['b', true],
  ['c', false],
])('the owner’s move to %s closes the suggestion', async (runtimeId, took) => {
  conversation.resetSuggestion = {
    runtimeId: 'b',
    at: new Date(),
    until: new Date(Date.now() + HOUR),
  }
  noteResetSwitch(conversation, runtimeId)
  await Bun.sleep(5)

  expect(events).toMatchObject([
    { event: 'use_before_reset_switched', properties: { took_suggestion: took } },
  ])
  expect(writes).toEqual([{ $unset: { resetSuggestion: '' } }])
})

test('a move after the reset is not counted', async () => {
  conversation.resetSuggestion = { runtimeId: 'b', at: new Date(0), until: new Date(1) }
  noteResetSwitch(conversation, 'b')
  await Bun.sleep(5)

  expect(events).toEqual([])
})

test.each([['2026-12-27T12:59:59.600Z'], ['2026-12-27T13:00:00.400Z']])(
  'a reset read at %s is counted in the same hour',
  async (until) => {
    conversation.resetSuggestion = { runtimeId: 'b', at: new Date(), until: new Date(until) }
    setSystemTime(new Date('2026-12-27T12:00:00Z'))
    noteResetSwitch(conversation, 'b')
    await Bun.sleep(5)
    setSystemTime()

    expect(events).toMatchObject([{ properties: { resets_at: '2026-12-27T13:00Z' } }])
  },
)
