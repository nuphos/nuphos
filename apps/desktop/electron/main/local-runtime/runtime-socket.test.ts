// A socket to a local agent says which agent it is for, so a sealed answer reaches only that one.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { RunningRuntime } from './controller-types.ts'

const openedFor: unknown[][] = []

mock.module('../../vault/sealed-teams.ts', { namedExports: { sealedTeams: () => ({}) } })
mock.module('../../vault/turns.ts', {
  namedExports: {
    sealingTurns:
      () =>
      (_socket: unknown, ...rest: unknown[]) =>
        openedFor.push(rest),
  },
})
mock.method(globalThis, 'WebSocket', function WebSocket() {})

const { runtimeSockets } = await import('./runtime-socket.ts')

test('an added agent is named by its own id, and a built-in one by its provider', () => {
  const running = { port: 1, controlKey: 'c', authKey: 'a' } as unknown as RunningRuntime
  const { connectRuntime } = runtimeSockets(
    {} as Parameters<typeof runtimeSockets>[0],
    '',
    () => 'mac',
    () => running,
  )

  connectRuntime('control', 'codex', undefined, 't1')
  connectRuntime('control', 'codex', 'work', 't1')

  assert.deepEqual(openedFor, [
    ['t1', 'codex'],
    ['t1', 'work'],
  ])
})
