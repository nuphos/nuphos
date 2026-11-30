import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { RuntimeExecution } from '../../../lib/runtimeExecution.ts'
import type { Tab } from './model.ts'

const reads: string[] = []
let deps: unknown[] | undefined

// Mock React's scheduling only: an effect runs again when one of its dependencies changed.
mock.module('react', {
  namedExports: {
    useEffect: (effect: () => void, next: unknown[]) => {
      if (deps?.every((value, index) => Object.is(value, next[index]))) return
      deps = next
      effect()
    },
  },
})
mock.module('../../../api.ts', {
  namedExports: {
    api: {
      agentListQueue: (sessionId: string) => {
        reads.push(sessionId)

        return Promise.resolve({ messages: [], held: {} })
      },
    },
  },
})
mock.module('./queuedAutoSend.ts', {
  namedExports: {
    syncQueued: (tab: Tab, _messages: unknown, held: unknown) => ({ ...tab, queueHeld: held }),
  },
})
const { useQueueSync } = await import('./useQueueSync.ts')

const runtime = (state: RuntimeExecution['state']): RuntimeExecution => ({
  state,
  schemaVersion: 2,
})

test('a turn the server starts from the queue is read again once it ends', async () => {
  let tabs = [{ id: 't', sessionId: 's', streaming: false } as Tab]
  const setTabs = (update: (tabs: Tab[]) => Tab[]) => {
    tabs = update(tabs)
  }
  const useSync = (runtimeState: RuntimeExecution) =>
    useQueueSync({
      activeTab: { ...tabs[0], runtimeState },
      setTabs: setTabs as never,
      teamId: 'team',
    })

  // The tab's own turn has ended, but the server already runs the queued message.
  useSync(runtime('active'))
  assert.deepEqual(reads, [])
  // Refused for usage, it goes back to the queue held.
  useSync(runtime('idle'))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(reads, ['s'])
  assert.deepEqual(tabs[0].queueHeld, {})
})

test('a waiting queue is read again while idle, so a message taken back elsewhere leaves the strip', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  reads.length = 0
  deps = undefined
  try {
    let tabs = [
      { id: 'w', sessionId: 'w', streaming: false, queued: [{ id: 'q', text: 'later' }] } as Tab,
    ]
    const setTabs = (update: (tabs: Tab[]) => Tab[]) => {
      tabs = update(tabs)
    }

    useQueueSync({ activeTab: tabs[0], setTabs: setTabs as never, teamId: 'team' })
    assert.deepEqual(reads, ['w'])
    // Another device takes it back; nothing tells this one.
    mock.timers.tick(5_000)
    assert.deepEqual(reads, ['w', 'w'])
  } finally {
    mock.timers.reset()
  }
})
