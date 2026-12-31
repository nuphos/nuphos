import { beforeEach, expect, test } from 'bun:test'

import { buildPendingUserMessage, enqueuePendingUserMessage } from '@/lib/agent/pending-messages'
import { claimAgentRunForSession } from '@/lib/agent/run-admission'
import { rememberRuntimeState } from '@/lib/claude-code-preview/runtime-state-store'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useRedis } from '@/lib/test/doubles/redis'
import { useSlackAgentBot } from '@/lib/test/doubles/slack-agent-bot'

import { serializeConversationList } from './conversations-list-view'
import { agentRuns, createAgentRun, registerAgentRun } from './run-registry'

// The list reports each row's runtime status from the stored push and the run
// store only; it never opens a runtime connection.
const runs = new Map<string, { streamId: string; startedAt: string }>()
// Each entry is one read of the run store, naming the sessions it asked about.
const runLookups: string[][] = []

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useIdentity({ getTeamMembers: async () => [] })
useSlackAgentBot({ getSlackAgentThreadsBySessionIds: async () => [] })
useDb({
  db: () =>
    ({
      collection: () => {
        // Empty, and chainable the way a chat's faces and preview read it.
        const cursor = {
          sort: () => cursor,
          limit: () => cursor,
          project: () => cursor,
          toArray: async () => [],
        }

        return { find: () => cursor, findOne: async () => null }
      },
    }) as never,
})
useAgentRunStore({
  getActiveAgentRunForSession: async (_userId: string, sessionId: string) => {
    runLookups.push([sessionId])

    return (runs.get(sessionId) ?? null) as never
  },
  getActiveAgentRunsForSessions: async (sessions: { sessionId: string }[]) => {
    runLookups.push(sessions.map(({ sessionId }) => sessionId))

    return sessions.map(({ sessionId }) => runs.get(sessionId) ?? null) as never
  },
})

beforeEach(() => {
  runs.clear()
  runLookups.length = 0
  agentRuns.clear()
})

const conversation = (sessionId: string) => ({
  sessionId,
  userId: 'user-a',
  teamId: 'team-a',
  claudeCodePreview: { openabSessionId: `openab-${sessionId}`, runtimeUrl: 'ws://runtime' },
})

const stored = (sessionId: string, state: string) =>
  rememberRuntimeState(
    'team-a',
    `openab-${sessionId}`,
    {
      state,
      schemaVersion: 2,
      actions: { send: state !== 'active', cancel: state === 'active', steer: false },
      epoch: 'runtime-1',
      revision: 1,
    } as never,
    sessionId,
  )

async function list(...sessionIds: string[]) {
  return (await serializeConversationList(
    sessionIds.map(conversation),
    { userId: 'user-a' } as never,
    'team-a',
    'en',
  )) as { runtimeState: { state: string; channelIds?: string[] }; activeRun: unknown }[]
}

test('a running turn whose snapshot is gone is still listed as active, with its run', async () => {
  runs.set('turn', { streamId: 'stream-1', startedAt: '2026-10-14T18:00:00.000Z' })
  const [row] = await list('turn')

  expect(row?.runtimeState.state).toBe('active')
  expect(row?.activeRun).toEqual({ streamId: 'stream-1', startedAt: '2026-10-14T18:00:00.000Z' })
})

test('no snapshot and no run reads as ready for the next message, never an error', async () => {
  const [row] = await list('quiet')

  expect(row?.runtimeState).toMatchObject({ state: 'dormant', actions: { send: true } })
  expect(row?.activeRun).toBeNull()
})

test('a stored idle snapshot is listed as-is without asking the run store', async () => {
  stored('idle', 'idle')
  stored('busy', 'active')
  runs.set('busy', { streamId: 'stream-2', startedAt: '2026-10-14T18:00:00.000Z' })
  const [idle, busy] = await list('idle', 'busy')

  expect(idle?.runtimeState.state).toBe('idle')
  expect(busy?.runtimeState.state).toBe('active')
  expect(busy?.activeRun).toMatchObject({ streamId: 'stream-2' })
  expect(runLookups).toEqual([['busy']])
})

test('a turn its runtime still calls active after its run ended is ready, not working elsewhere', async () => {
  // The runtime's push lags its run's end: alone, it would be a turn that answers no channel.
  stored('ended', 'active')
  const [row] = await list('ended')

  expect(row?.runtimeState).toMatchObject({ state: 'dormant', actions: { send: true } })
  expect(row?.runtimeState.channelIds).toBeUndefined()
  expect(row?.activeRun).toBeNull()
})

test('a request its ended run left waiting stays listed, so the app can answer it', async () => {
  const requests = [{ kind: 'client-tool', waitId: 'wait-1' }]

  rememberRuntimeState(
    'team-a',
    'openab-paused',
    { state: 'active', phase: 'waiting_for_input', schemaVersion: 2, requests } as never,
    'paused',
  )
  const [row] = await list('paused')

  expect(row?.runtimeState).toMatchObject({ state: 'active', requests })
  expect(row?.activeRun).toBeNull()
})

test('a page asks the run store once, not once per row', async () => {
  runs.set('b', { streamId: 'stream-b', startedAt: '2026-10-14T18:00:00.000Z' })
  const rows = await list('a', 'b', 'c')

  expect(runLookups).toEqual([['a', 'b', 'c']])
  expect(rows.map((row) => row.runtimeState.state)).toEqual(['dormant', 'active', 'dormant'])
  expect(rows[1]?.activeRun).toEqual({
    streamId: 'stream-b',
    startedAt: '2026-10-14T18:00:00.000Z',
  })
})

test('a running turn names the channels it answers; a resting row names none', async () => {
  registerAgentRun(
    createAgentRun('user-a', 'answering', 'stream-3', undefined, {
      channelIds: ['channel-a'],
    }),
  )
  registerAgentRun(createAgentRun('user-a', 'own-chat', 'stream-4'))
  stored('idle', 'idle')
  const [answering, ownChat, idle] = await list('answering', 'own-chat', 'idle')

  expect(answering?.runtimeState).toMatchObject({ state: 'active', channelIds: ['channel-a'] })
  // Its activeRun keeps its shape; the channels ride on the snapshot.
  expect(answering?.activeRun).toEqual({ streamId: 'stream-3', startedAt: expect.any(String) })
  // A turn about its own chat shows no channel it typing.
  expect(ownChat?.runtimeState).toMatchObject({ state: 'active', channelIds: [] })
  expect(idle?.runtimeState.channelIds).toBeUndefined()
})

test('a row leaves out what only the open conversation or the server reads', async () => {
  const [row] = (await serializeConversationList(
    [
      {
        ...conversation('slim'),
        title: 'Slim',
        credentialAccess: { awsRoleIds: ['role-a'] },
        claudeCodePreviewContext: { cwd: '/w' },
        initialSessionConfig: { model: 'm' },
        compactionSummary: 'summary',
        tokenUsage: {
          inputTokens: 1_000_000,
          providers: [
            { provider: 'vertex.anthropic', modelId: 'claude-opus-5', inputTokens: 1_000_000 },
          ],
        },
      },
    ],
    { userId: 'user-a' } as never,
    'team-a',
    'en',
  )) as Record<string, unknown>[]

  expect(row?.title).toBe('Slim')
  expect(row?.tokenUsage).toEqual({ costUsd: 5 })
  // The desktop chat summary counts connectors and devices from the polled row.
  expect(row?.credentialAccess).toEqual({ awsRoleIds: ['role-a'] })
  for (const field of [
    'claudeCodePreview',
    'claudeCodePreviewContext',
    'initialSessionConfig',
    'compactionSummary',
  ]) {
    expect(row).not.toHaveProperty(field)
  }
})

test('a Bot whose queue a usage limit holds is out of usage in the list, as its chat says', async () => {
  const until = new Date(Date.now() + 60 * 60 * 1000).toISOString()

  await enqueuePendingUserMessage('user-a', 'held-bot', {
    ...buildPendingUserMessage({ renderedText: 'hello', source: 'user' }),
    usageHold: { until },
  })
  const [held, free] = (await serializeConversationList(
    [
      { ...conversation('held-bot'), avatar: 'held.png' },
      { ...conversation('free-bot'), avatar: 'free.png' },
    ],
    { userId: 'user-a' } as never,
    'team-a',
    'zh-TW',
  )) as { presence?: unknown }[]

  expect(held?.presence).toEqual({
    state: 'offline',
    reason: 'usage_limit',
    resetsAt: until,
    message: '這個 Bot 的用量已用完。',
    action: 'none',
  })
  expect(free?.presence).toEqual({ state: 'online' })
})

test("a group chat says so, so a client never takes it for a Bot's 1:1 chat", async () => {
  const [group, chat] = (await serializeConversationList(
    [
      { ...conversation('group'), kind: 'channel', group: true, agentSessionIds: [] },
      { ...conversation('chat'), kind: 'channel', agentSessionIds: [] },
    ],
    { userId: 'user-a' } as never,
    'team-a',
    'en',
  )) as Record<string, unknown>[]

  expect(group?.group).toBe(true)
  expect(chat?.group).toBeUndefined()
})

const failedReply = (sessionId: string) =>
  rememberRuntimeState(
    'team-a',
    `openab-${sessionId}`,
    {
      state: 'idle',
      schemaVersion: 2,
      phase: 'failed',
      label: 'Failed',
      actions: { send: true, cancel: false, steer: false },
      lastOutcome: { error: { message: 'workspace routing discovery failed' } },
      epoch: 'runtime-1',
      revision: 1,
    } as never,
    sessionId,
  )

const waiting = (sessionId: string, fields: object) =>
  enqueuePendingUserMessage('user-a', sessionId, {
    ...buildPendingUserMessage({ source: 'agent.thread', renderedText: 'Check it' }),
    ...fields,
  })

const shown = async (sessionId: string) =>
  (await list(sessionId))[0]!.runtimeState as { phase?: string; lastOutcome?: unknown }

test('a failure whose message the queue will send again is not listed', async () => {
  failedReply('retried')
  await waiting('retried', { attempts: 1 })
  const state = await shown('retried')

  expect(state.phase).toBe('idle')
  expect(state.lastOutcome).toBeUndefined()
})

test('a failure is not listed while a turn holds the session for its next try', async () => {
  failedReply('trying')
  const release = await claimAgentRunForSession('user-a', 'trying')

  expect((await shown('trying')).phase).toBe('idle')
  release!()
  expect((await shown('trying')).phase).toBe('failed')
})

test.each([
  ['given up', undefined],
  ['followed by a message no turn has taken', {}],
  ['held by the usage limit', { attempts: 1, usageHold: {} }],
  ['retried with a set wait, maybe without end', { attempts: 3, retryAfter: '2099-01-01' }],
])('a failure %s stays listed', async (name, fields) => {
  failedReply(name)
  if (fields) await waiting(name, fields)

  expect((await shown(name)).phase).toBe('failed')
})

test('a forgotten failure is listed until its message is queued to be sent again', async () => {
  const phase = async () =>
    (
      (await serializeConversationList(
        [{ sessionId: 'forgotten', userId: 'user-a', teamId: 'team-a', forgottenFailure: 'Gone' }],
        { userId: 'user-a' } as never,
        'team-a',
        'en',
      )) as { runtimeState: { phase?: string } }[]
    )[0]!.runtimeState.phase

  expect(await phase()).toBe('failed')
  await waiting('forgotten', { attempts: 1 })
  expect(await phase()).toBe('idle')
})
