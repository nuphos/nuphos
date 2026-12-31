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
  let events:
    { opened: () => void; closed: (refused?: number, reason?: string) => void } | undefined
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
    drop: (refused?: number, reason?: string) => events?.closed(refused, reason),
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

  desktop.drop(409)
  assert.deepEqual(desktop.kinds(), ['connecting', 'stopped'])
  assert.deepEqual(desktop.last(), {
    kind: 'stopped',
    reason: 'denied',
    message: refusalMessage(409),
  })
  assert.equal(desktop.fire(), false)
  assert.equal(desktop.attached(), 1)
})

test('the computer’s own reason is shown, also once the desktop was live', () => {
  const desktop = harness()
  const reason = 'Sharing was stopped on this computer.'

  desktop.open()
  desktop.drop(409, reason)
  assert.deepEqual(desktop.last(), { kind: 'stopped', reason: 'denied', message: reason })
})

test('a desktop that was shown and is then not found reconnects until its computer is back', () => {
  const desktop = harness()

  desktop.open()
  // The computer dropped: the backend does not find its desktop until it is back.
  desktop.drop(404)
  assert.equal(desktop.last()?.kind, 'reconnecting')
  assert.ok(desktop.fire())
  desktop.drop(404)
  assert.equal(desktop.last()?.kind, 'reconnecting')
  assert.ok(desktop.fire())
  desktop.open()
  assert.equal(desktop.last()?.kind, 'connected')
  assert.equal(desktop.attached(), 3)
})

test('a desktop that was never shown, or is refused for another reason, stops at once', () => {
  const never = harness()

  never.drop(404)
  assert.deepEqual(never.last(), {
    kind: 'stopped',
    reason: 'denied',
    message: refusalMessage(404),
  })
  assert.equal(never.fire(), false)

  for (const status of [403, 409]) {
    const shown = harness()

    shown.open()
    shown.drop(status)
    assert.deepEqual(shown.last(), {
      kind: 'stopped',
      reason: 'denied',
      message: refusalMessage(status),
    })
    assert.equal(shown.fire(), false, String(status))
  }

  // Trying again starts over: not found before anything is shown again stops at once.
  const again = harness()

  again.open()
  again.connection.restart()
  again.drop(404)
  assert.equal(again.last()?.kind, 'stopped')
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
