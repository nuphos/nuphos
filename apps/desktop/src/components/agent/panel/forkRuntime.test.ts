import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { NewTaskRuntime } from './forkRuntime.ts'

const wait = () => Promise.resolve()

mock.module('../../../i18n/index.ts', { namedExports: { t: (text: string) => text } })
const { callersRuntime } = await import('./forkRuntime.ts')

const own = { id: 'own', provider: 'codex', label: 'Codex' }
const state = (over: Partial<Record<keyof NewTaskRuntime, unknown>>) =>
  ({
    newConversationRuntime: null,
    runtimeInstancesError: null,
    runtimeInstancesLoading: false,
    ...over,
  }) as NewTaskRuntime

test('waits for the runtimes to load, then takes the one a new task would use', async () => {
  let now = state({ runtimeInstancesLoading: true })
  let waits = 0

  const result = await callersRuntime(
    () => now,
    async () => {
      if (++waits === 3) now = state({ newConversationRuntime: own })
    },
  )

  assert.equal(waits, 3)
  assert.deepEqual(result, { runtime: own })
})

test('runtimes that never load, or fail to, are not reported as having none', async () => {
  const refusal = { refusal: 'Could not load runtimes' }

  assert.deepEqual(
    await callersRuntime(() => state({ runtimeInstancesLoading: true }), wait),
    refusal,
  )
  assert.deepEqual(
    await callersRuntime(() => state({ runtimeInstancesError: 'offline' }), wait),
    refusal,
  )
})
