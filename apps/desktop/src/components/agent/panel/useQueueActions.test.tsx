import assert from 'node:assert/strict'

import { beforeEach, mock, test } from 'bun:test'

import type { Tab } from './model'

// The hook runs outside a renderer: `useCallback` is the identity, and the
// server and the toast are replaced so a test sees what a move asked and showed.
const reorders: { sessionId: string; ids: string[] }[] = []
const toasts: string[] = []
let refuse = false
let serverQueue: string[] = []

mock.module('react', () => ({ useCallback: (fn: unknown) => fn }))
mock.module('../../../api', () => ({
  api: {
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
