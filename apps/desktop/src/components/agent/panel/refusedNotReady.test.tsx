import assert from 'node:assert/strict'
import { test } from 'bun:test'

import { applyStreamEvent } from './agentEventsApply'

import type { Tab } from './model'

test('a message refused because the runtime is not ready stays in the chat with the reason', () => {
  let tabs = [
    { id: 'tab-1', sessionId: 's1', streamId: 'mine', streaming: true, messages: [{ id: 'm1' }] },
  ] as unknown as Tab[]
  const ctx = {
    flushTextBuffer: () => {},
    queueTranscriptSync: () => {},
    setTabs: (next: (prev: Tab[]) => Tab[]) => {
      tabs = next(tabs)
    },
  }

  applyStreamEvent(ctx as never, 'mine', { type: 'runtime-not-ready' }, 'runtime-not-ready')

  assert.equal(tabs[0].error, "The runtime isn't ready yet")
  assert.equal(tabs[0].streaming, false)
  assert.deepEqual(
    tabs[0].messages.map((message) => message.id),
    ['m1'],
  )
})
