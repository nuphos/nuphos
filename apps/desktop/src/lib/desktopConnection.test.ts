import assert from 'node:assert/strict'
import test from 'node:test'

import { keepDesktopConnected, refusalMessage } from './desktopConnection.ts'

import type { DesktopPhase } from './desktopConnection.ts'

// Run with: cd apps/desktop && node --experimental-strip-types --test src/lib/desktopConnection.test.ts

/** Timers that run when told, and a clock that moves when told. */
function fakeTimers() {
  let now = 0
  const pending: { run: () => void; at: number }[] = []

  return {
    timers: {
      set: (run: () => void, ms: number) => pending.push({ run, at: now + ms }),
      clear: () => {
        pending.length = 0
      },
      now: () => now,
    },
    advance: (ms: number) => {
      now += ms
    },
    /** Runs the next scheduled reconnect; false when none is waiting. */
    fire: () => {
      const next = pending.shift()

      next?.run()

      return Boolean(next)
    },
  }
}

/** A desktop whose connections the test opens and drops. */
function harness() {
  const clock = fakeTimers()
  const phases: DesktopPhase[] = []
  let events: { opened: () => void; closed: (refused?: string) => void } | undefined
  let attached = 0
  let detached = 0
  const connection = keepDesktopConnected({
    attach: (on) => {
      attached++
      events = on

      return () => {
        detached++
      }
    },
    onPhase: (phase) => phases.push(phase),
    timers: clock.timers,
  })

  return {
    ...clock,
    connection,
    kinds: () => phases.map((phase) => phase.kind),
    last: () => phases.at(-1),
    attached: () => attached,
    detached: () => detached,
    open: () => events?.opened(),
    drop: (refused?: string) => events?.closed(refused),
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test('a dropped socket reconnects with backoff, and a stable connection resets it', async () => {
  const desktop = harness()

  for (let i = 0; i < 3; i++) {
    desktop.drop()
    assert.ok(desktop.fire())
  }
  assert.equal(desktop.attached(), 4)
  await settle()
  assert.equal(desktop.detached(), 3)
  desktop.open()
  desktop.advance(30_000)
  desktop.drop()
  assert.equal(desktop.last()?.kind, 'reconnecting')
})

test('the backend refusing the desktop says why and stops without retrying', () => {
  const desktop = harness()

  desktop.drop(refusalMessage(409))
  assert.deepEqual(desktop.kinds(), ['connecting', 'stopped'])
  assert.deepEqual(desktop.last(), {
    kind: 'stopped',
    reason: 'denied',
    message: refusalMessage(409),
  })
  assert.equal(desktop.fire(), false)
  assert.equal(desktop.attached(), 1)
})

test('only answers that retrying cannot change count as a refusal', () => {
  for (const status of [403, 404, 409]) assert.ok(refusalMessage(status), String(status))
  for (const status of [undefined, 401, 429, 500, 502, 504])
    assert.equal(refusalMessage(status), undefined, String(status))
})

test('a desktop that never answers stops after a few tries instead of looping', () => {
  const desktop = harness()

  desktop.drop()
  while (desktop.fire()) desktop.drop()
  assert.equal(desktop.last()?.kind, 'stopped')
  assert.equal(desktop.kinds().filter((kind) => kind === 'reconnecting').length, 6)
  // Trying again starts over.
  desktop.connection.restart()
  assert.equal(desktop.last()?.kind, 'connecting')
})
