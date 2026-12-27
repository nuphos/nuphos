import assert from 'node:assert/strict'

import { beforeEach, mock, test } from 'bun:test'

import type { Tab } from './model'

// The hook runs outside a renderer: `useCallback` is the identity, and the
// server and the toast are replaced so a test sees what a move asked and showed.
const reorders: { sessionId: string; ids: string[] }[] = []
const toasts: string[] = []
let refuse = false
let serverQueue: string[] = []
const unqueued: string[] = []
let failWith: unknown

mock.module('react', () => ({ useCallback: <T,>(fn: T) => fn }))
mock.module('../../../api', () => ({
  api: {
    agentUnqueueMessage: (_session: string, id: string) => {
      unqueued.push(id)

      return failWith ? Promise.reject(failWith) : Promise.resolve()
    },
    agentReorderQueue: (sessionId: string, ids: string[]) => {
      reorders.push({ sessionId, ids })

      return refuse ? Promise.reject(new Error('not_found')) : Promise.resolve({ ok: true })
    },
    agentListQueue: () =>
      Promise.resolve({
        messages: serverQueue.map((id) => ({ id, mine: true, text: id })),
      }),
  },
}))
mock.module('../../ui/toast', () => ({
  toast: { apiError: (title: string) => toasts.push(title) },
}))

const { useQueueActions } = await import('./useQueueActions')

function useStrip(ids: string[]) {
  const tabsRef = {
    current: [
      {
        id: 'tab',
        sessionId: 'session-1',
        messages: [],
        queued: ids.map((id) => ({ id, text: id, filePaths: [] })),
      } as unknown as Tab,
    ],
  }
  const setTabs = (update: Tab[] | ((previous: Tab[]) => Tab[])) => {
    tabsRef.current = typeof update === 'function' ? update(tabsRef.current) : update
  }
  const actions = useQueueActions({
    tabsRef,
    setTabs,
    teamId: 'team-1',
    sendSteering: async () => {},
  } as unknown as Parameters<typeof useQueueActions>[0])

  return { actions, order: () => tabsRef.current[0]!.queued!.map((item) => item.id) }
}

beforeEach(() => {
  reorders.length = 0
  toasts.length = 0
  refuse = false
  serverQueue = []
  unqueued.length = 0
  failWith = undefined
})

test('moving a message up swaps it with the one ahead, here and on the server', async () => {
  const { actions, order } = useStrip(['first', 'second', 'third'])

  await actions.moveQueuedUp('tab', 'third')

  assert.deepEqual(order(), ['first', 'third', 'second'])
  assert.deepEqual(reorders, [{ sessionId: 'session-1', ids: ['third', 'second'] }])
})

test('the first message has nothing ahead to pass', async () => {
  const { actions, order } = useStrip(['first', 'second'])

  await actions.moveQueuedUp('tab', 'first')

  assert.deepEqual(order(), ['first', 'second'])
  assert.deepEqual(reorders, [])
})

test('a refused move shows the queue as the server has it and says so', async () => {
  const { actions, order } = useStrip(['first', 'second'])

  refuse = true
  serverQueue = ['first']
  await actions.moveQueuedUp('tab', 'second')

  assert.deepEqual(order(), ['first'])
  assert.deepEqual(toasts, ['Could not move the message'])
})

const failedTab = {
  id: 'tab-1',
  sessionId: 'session-1',
  queued: [{ id: 'q1', text: 'Check the deploy', filePaths: [], failed: 'Network error' }],
} as unknown as Tab

function useActions() {
  const state = { tabs: [failedTab] }
  const { removeQueued } = useQueueActions({
    tabsRef: { current: state.tabs },
    setTabs: (next: Tab[] | ((prev: Tab[]) => Tab[])) => {
      state.tabs = typeof next === 'function' ? next(state.tabs) : next
    },
    teamId: 'team-1',
    sendSteering: async () => {},
  } as never)

  return { removeQueued, queued: () => state.tabs[0].queued }
}

// The request behind a failed row may have reached the server (#5951), so Retry
// and take back ask the server to drop it first; a 404 means it never held it.
test('taking back a failed row asks the server to drop it, and a 404 is fine', async () => {
  failWith = new Error(
    `__ATLAS_API_ERROR__${JSON.stringify({ code: 'not_found', message: 'gone' })}`,
  )
  const a = useActions()

  assert.equal(await a.removeQueued('tab-1', 'q1'), true)
  assert.deepEqual(unqueued, ['q1'])
  assert.equal(a.queued()?.length, 0)
})

test('Retry must not send again when the server could not drop the original', async () => {
  failWith = new Error('offline')
  const a = useActions()

  assert.equal(await a.removeQueued('tab-1', 'q1'), false)
  assert.equal(a.queued()?.[0]?.failed, 'Network error')
})

test('a message that could not be opened is not sent into the running turn', async () => {
  const sent: string[] = []
  const tab = {
    id: 'tab-1',
    sessionId: 'session-1',
    runtimeState: { schemaVersion: 2, actions: { steer: true } },
    queued: [
      { id: 'q1', text: 'This message cannot be shown', filePaths: [], unreadable: true },
      { id: 'q2', text: 'Water the office plants', filePaths: [] },
    ],
  } as unknown as Tab
  const { steerQueued } = useQueueActions({
    tabsRef: { current: [tab] },
    setTabs: () => {},
    teamId: 'team-1',
    sendSteering: async (_tab: string, _text: string, _files: string[], id: string) => {
      sent.push(id)
    },
  } as never)

  await steerQueued('tab-1', 'q1')
  await steerQueued('tab-1', 'q2')

  assert.deepEqual(sent, ['q2'])
})
