import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

const calls: string[] = []
let presence: { state: string; reason?: string } | undefined

mock.module('../../api.ts', {
  namedExports: {
    api: {
      agentGetConversation: async (_id: string, _team: string, opts: { tail: number }) => {
        calls.push(opts.tail === 1 ? 'probe' : 'full')

        return { messageCount: 1, title: 'c', messages: [] }
      },
      agentListChannelAgents: async () => ({
        agents: presence ? [{ sessionId: 'bot', title: 'Bot', presence }] : [],
      }),
    },
  },
})

// Analytics loads only in the app.
mock.module('../../lib/chatSwitchTiming.ts', { namedExports: { useChatSwitchShown: () => {} } })

const { createQueryClient } = await import('../../lib/query/client.ts')
const { queryKeys } = await import('../../lib/query/keys.ts')
const { channelRetryMs, loadChannel, prefetchChannel, presencePollMs, refreshChannel } =
  await import('./useChannel.ts')
const { applyChange } = await import('./agentChanges.ts')

test("a Bot's computer coming back shows without a post, from the probe alone (#6843)", async () => {
  const client = createQueryClient()
  const load = () =>
    client.query({
      queryKey: queryKeys.channel('t', 'group'),
      queryFn: () => loadChannel(client, 't', 'group'),
      staleTime: 0,
    })

  presence = { state: 'offline', reason: 'computer_offline' }
  await load()
  presence = { state: 'online' }
  const { agents } = await load()

  assert.deepEqual(
    agents.map((agent) => agent.presence),
    [{ state: 'online' }],
  )
  assert.deepEqual(calls.splice(0), ['full', 'probe'], 'the unchanged chat is not read again')
  presence = undefined
  client.clear()
})

test('with the push up, only a chat with Bots in it polls, for their presence', () => {
  const loaded = (agents: number) =>
    ({ data: { agents: Array.from({ length: agents }, () => ({})), detail: {} } }) as never

  assert.equal(presencePollMs(loaded(2), { now: Date.now() }), 10_000)
  assert.equal(presencePollMs(loaded(0)), false, 'people alone change only by push')
})

test('a chat reads its Bots closely while one answers it or a post may have woken one', () => {
  const now = Date.parse('2026-12-24T12:00:00Z')
  const own = new Set<string>()
  const working = { sessionId: 'bot', runtimeState: { state: 'active' } }
  const loaded = (agents: object[], transcriptUpdatedAt: string) =>
    ({ data: { agents, detail: { transcriptUpdatedAt } } }) as never

  assert.equal(
    presencePollMs(loaded([working], '2026-12-24T11:00:00Z'), { own, now }),
    2_000,
    'a member sees a turn only from this list',
  )
  assert.equal(
    presencePollMs(loaded([{ sessionId: 'bot' }], '2026-12-24T11:59:50Z'), { own, now }),
    2_000,
  )
  assert.equal(
    presencePollMs(loaded([{ sessionId: 'bot' }], '2026-12-24T11:59:00Z'), { own, now }),
    10_000,
  )
})

test('a viewer who has every Bot’s state themselves reads the list no faster', () => {
  const now = Date.parse('2026-12-24T12:00:00Z')
  const working = { sessionId: 'mine', runtimeState: { state: 'active' } }
  const loaded = (agents: object[]) =>
    ({ data: { agents, detail: { transcriptUpdatedAt: '2026-12-24T11:59:55Z' } } }) as never

  assert.equal(
    presencePollMs(loaded([working]), { own: new Set(['mine']), now }),
    10_000,
    'an owner in a chat with their Bot already has its state',
  )
  assert.equal(
    presencePollMs(loaded([working, { sessionId: 'theirs' }]), { own: new Set(['mine']), now }),
    2_000,
    'one Bot they cannot read is enough',
  )
})

test('a post dated ahead of a slow clock does not hold the close reading open', () => {
  const now = Date.parse('2026-12-24T11:00:00Z')
  const ahead = {
    agents: [{ sessionId: 'bot' }],
    detail: { transcriptUpdatedAt: '2026-12-24T12:00:00Z' },
  }

  assert.equal(presencePollMs({ data: ahead } as never, { own: new Set<string>(), now }), 10_000)
})

test('a refresh from any pane of the channel fetches it all, even with nothing changed', async () => {
  const client = createQueryClient()
  const load = () =>
    client.query({
      queryKey: queryKeys.channel('t', 'c'),
      queryFn: () => loadChannel(client, 't', 'c'),
      staleTime: 0,
    })

  await load()
  assert.deepEqual(calls.splice(0), ['full'], 'a chat with nothing on hand reads it all at once')
  await load()
  assert.deepEqual(calls.splice(0), ['probe'], 'with a copy on hand, only the probe')
  // Another pane posted: its refresh must reach the load every pane shares.
  await refreshChannel(client, 't', 'c')
  await load()
  assert.deepEqual(calls.splice(0), ['full'], 'known to be behind: no probe first')
  client.clear()
})

test('a pushed change reads the chat in one round trip, not a probe and then the rest', async () => {
  const client = createQueryClient()
  const key = queryKeys.channel('t', 'pushed')

  await client.fetchQuery({ queryKey: key, queryFn: () => loadChannel(client, 't', 'pushed') })
  calls.splice(0)
  applyChange(client, { teamId: 't', sessionId: 'pushed' })
  await client.fetchQuery({ queryKey: key, queryFn: () => loadChannel(client, 't', 'pushed') })
  assert.deepEqual(calls.splice(0), ['full'])
  client.clear()
})

test('a channel whose first load fails tries again in 8 s, then backs off', () => {
  const failed = (errorUpdateCount: number, dataUpdatedAt = 0, errorUpdatedAt = 0) =>
    channelRetryMs({ status: 'error', errorUpdateCount, dataUpdatedAt, errorUpdatedAt } as never)

  assert.deepEqual(
    [1, 2, 3, 4, 5].map((count) => failed(count)),
    [8_000, 16_000, 32_000, 60_000, 60_000],
  )
  assert.equal(failed(9, 1_000, 2_000), 8_000, 'a channel that just loaded starts short too')
  // Fixed per attempt, so a rerender between attempts never pushes the next one back.
  assert.equal(failed(9, 1_000, 31_000), 30_000)
})

test('a chat whose read failed, one left or deleted, is not prefetched again', async () => {
  const client = createQueryClient()
  const queryKey = queryKeys.channel('t', 'gone')

  await client
    .query({ queryKey, queryFn: () => Promise.reject(new Error('404')), retry: false })
    .catch(() => {})
  calls.splice(0)
  prefetchChannel(client, 't', 'gone')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(calls, [], 'no read for a chat that already failed')
  prefetchChannel(client, 't', 'c')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(calls.splice(0), ['full'], 'one never read is read at once')
  client.clear()
})
