import assert from 'node:assert/strict'
import { mock, test } from 'bun:test'

const unqueued: string[] = []
let failWith: unknown

mock.module('react', () => ({ useCallback: <T,>(fn: T) => fn }))
mock.module('../../../api', () => ({
  api: {
    agentUnqueueMessage: (_session: string, id: string) => {
      unqueued.push(id)

      return failWith ? Promise.reject(failWith) : Promise.resolve()
    },
  },
}))
mock.module('../../ui/toast', () => ({ toast: { apiError: () => {} } }))

const { useQueueActions } = await import('./useQueueActions')

import type { Tab } from './model'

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
