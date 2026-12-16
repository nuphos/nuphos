import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPointAndAsk, POINT_SHORTCUT, pointPrompt } from './point-and-ask-core.ts'

import type { PointShortcuts } from './point-and-ask-core.ts'
import type { PointSnapshotResult } from './point-helper.ts'

const window = {
  app: 'Safari',
  bundleId: 'com.apple.Safari',
  title: 'Pricing',
  bounds: { x: 120, y: 60, width: 1100, height: 800 },
}

const picture = (fields: Partial<PointSnapshotResult> = {}) =>
  ({
    ok: true,
    file: '/pictures/point-1.jpg',
    width: 1600,
    height: 1000,
    display: { x: 0, y: 0, width: 1512, height: 982 },
    point: { x: 640, y: 412 },
    window,
    ...fields,
  }) as PointSnapshotResult

/** Global shortcuts as Electron keeps them; taken lists accelerators another app holds. */
function shortcuts(taken: string[] = []) {
  const held = new Map<string, () => void>()
  const api: PointShortcuts = {
    register: (accelerator, callback) => {
      if (taken.includes(accelerator) || held.has(accelerator)) return false
      held.set(accelerator, callback)

      return true
    },
    unregister: (accelerator) => {
      held.delete(accelerator)
    },
  }

  return { api, held, press: (accelerator: string) => held.get(accelerator)?.() }
}

function setup(snapshot: () => Promise<PointSnapshotResult> = () => Promise.resolve(picture())) {
  const keys = shortcuts()
  const delivered: unknown[] = []
  const removed: string[] = []
  const points: unknown[] = []
  const pointAndAsk = createPointAndAsk({
    shortcuts: keys.api,
    cursor: () => ({ x: 640, y: 412 }),
    snapshot: (point) => {
      points.push(point)

      return snapshot()
    },
    deliver: (chat) => delivered.push(chat),
    remove: (file) => removed.push(file),
  })

  return { keys, delivered, removed, points, pointAndAsk }
}

/** A picture that arrives when the test says so. */
function later() {
  let resolve: ((result: PointSnapshotResult) => void) | undefined
  const promise = new Promise<PointSnapshotResult>((done) => {
    resolve = done
  })

  return { promise, arrive: () => resolve?.(picture()) }
}

test('says what the marker points at', () => {
  assert.equal(
    pointPrompt(window),
    'Pointed at: Safari — "Pricing" (marker in the attached screenshot)',
  )
  assert.equal(
    pointPrompt({ ...window, title: '' }),
    'Pointed at: Safari (marker in the attached screenshot)',
  )
  assert.equal(pointPrompt(null), 'Pointed at the marker in the attached screenshot')
})

test('holds the shortcut only while on', () => {
  const { keys, pointAndAsk } = setup()

  assert.equal(pointAndAsk.registered, false)
  pointAndAsk.setEnabled(true)
  pointAndAsk.setEnabled(true)
  assert.equal(pointAndAsk.registered, true)
  assert.deepEqual([...keys.held.keys()], [POINT_SHORTCUT])
  pointAndAsk.setEnabled(false)
  assert.equal(pointAndAsk.registered, false)
  assert.equal(keys.held.size, 0)
})

test('reports a shortcut another app holds', () => {
  const keys = shortcuts([POINT_SHORTCUT])
  const pointAndAsk = createPointAndAsk({
    shortcuts: keys.api,
    cursor: () => ({ x: 0, y: 0 }),
    snapshot: () => Promise.resolve(picture()),
    deliver: () => 0,
    remove: () => 0,
  })

  pointAndAsk.setEnabled(true)
  assert.equal(pointAndAsk.registered, false)
})

test('the shortcut opens a task with the picture of what the pointer is over', async () => {
  const { delivered, points, pointAndAsk } = setup()

  await pointAndAsk.ask()
  assert.deepEqual(points, [{ x: 640, y: 412 }])
  assert.deepEqual(delivered, [
    {
      prompt: 'Pointed at: Safari — "Pricing" (marker in the attached screenshot)',
      files: ['/pictures/point-1.jpg'],
    },
  ])
})

test('Escape is held only while a picture is on its way, and drops it', async () => {
  const slow = later()
  const { keys, delivered, removed, pointAndAsk } = setup(() => slow.promise)
  const asking = pointAndAsk.ask()

  assert.equal(keys.held.has('Escape'), true)
  keys.press('Escape')
  slow.arrive()
  await asking
  assert.equal(keys.held.has('Escape'), false)
  assert.deepEqual(delivered, [])
  assert.deepEqual(removed, ['/pictures/point-1.jpg'])
})

test('a second press while a picture is on its way does nothing', async () => {
  const slow = later()
  const { delivered, points, pointAndAsk } = setup(() => slow.promise)
  const asking = pointAndAsk.ask()

  await pointAndAsk.ask()
  slow.arrive()
  await asking
  assert.equal(points.length, 1)
  assert.equal(delivered.length, 1)
})

test('no picture opens no task and lets go of Escape', async (t) => {
  t.mock.method(console, 'warn', () => 0)
  const { keys, delivered, pointAndAsk } = setup(() =>
    Promise.resolve({ ok: false, error: 'no-screen-access' }),
  )

  await pointAndAsk.ask()
  assert.deepEqual(delivered, [])
  assert.equal(keys.held.has('Escape'), false)
})
