import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createPointAndAsk,
  POINT_SHORTCUT,
  POINT_SHORTCUTS,
  pointMessage,
  pointPreference,
  pointTo,
} from './point-and-ask-core.ts'

import type { PointCapture, PointShortcuts } from './point-and-ask-core.ts'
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
  const opened: PointCapture[] = []
  const hudKeys: string[] = []
  const pointAndAsk = createPointAndAsk({
    shortcuts: keys.api,
    cursor: () => ({ x: 640, y: 412 }),
    snapshot: (point) => {
      points.push(point)

      return snapshot()
    },
    hud: { open: (capture) => opened.push(capture), key: (key) => hudKeys.push(key) },
    deliver: (chat) => delivered.push(chat),
    remove: (file) => removed.push(file),
  })

  return { keys, delivered, removed, points, opened, hudKeys, pointAndAsk }
}

test('the message is the question, then what the marker points at', () => {
  assert.equal(pointMessage(' Why? ', window), 'Why?\n\nPointed at: Safari — "Pricing"')
  assert.equal(pointMessage('Why?', { ...window, title: '' }), 'Why?\n\nPointed at: Safari')
  assert.equal(pointMessage('Why?', null), 'Why?')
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
    hud: { open: () => 0, key: () => 0 },
    deliver: () => 0,
    remove: () => 0,
  })

  pointAndAsk.setEnabled(true)
  assert.equal(pointAndAsk.registered, false)
  // Another shortcut is free.
  pointAndAsk.setEnabled(true, POINT_SHORTCUTS[1])
  assert.equal(pointAndAsk.registered, true)
  assert.deepEqual([...keys.held.keys()], [POINT_SHORTCUTS[1]])
})

test('a new shortcut lets the old one go', () => {
  const { keys, pointAndAsk } = setup()

  pointAndAsk.setEnabled(true)
  pointAndAsk.setEnabled(true, POINT_SHORTCUTS[2])
  assert.deepEqual([...keys.held.keys()], [POINT_SHORTCUTS[2]])
})

test('the shortcut pictures what the pointer is over and opens the HUD', async () => {
  const { keys, opened, points, delivered, pointAndAsk } = setup()

  await pointAndAsk.ask()
  assert.deepEqual(points, [{ x: 640, y: 412 }])
  assert.deepEqual(opened, [{ point: { x: 640, y: 412 }, picture: picture() }])
  assert.equal(keys.held.has('Escape'), true)
  assert.deepEqual(delivered, [])
})

test('keys while the HUD is open go to it', async () => {
  const { keys, hudKeys, points, pointAndAsk } = setup()

  await pointAndAsk.ask()
  await pointAndAsk.ask()
  keys.press('Escape')
  assert.deepEqual(hudKeys, ['shortcut', 'escape'])
  assert.equal(points.length, 1)
})

test('sending delivers the question with its picture and lets go of Escape', async () => {
  const { keys, delivered, pointAndAsk } = setup()

  await pointAndAsk.ask()
  assert.equal(pointAndAsk.send('   '), false)
  assert.equal(pointAndAsk.send('Why?', { sessionId: 'session-1' }), true)
  assert.deepEqual(delivered, [
    {
      prompt: 'Why?\n\nPointed at: Safari — "Pricing"',
      files: ['/pictures/point-1.jpg'],
      sessionId: 'session-1',
    },
  ])
  assert.equal(keys.held.has('Escape'), false)
  // Sent once: a second send has nothing left to send.
  assert.equal(pointAndAsk.send('Why?'), false)
})

test('cancelling drops the picture and lets go of Escape', async () => {
  const { keys, delivered, removed, pointAndAsk } = setup()

  await pointAndAsk.ask()
  pointAndAsk.cancel()
  assert.deepEqual(removed, ['/pictures/point-1.jpg'])
  assert.deepEqual(delivered, [])
  assert.equal(keys.held.has('Escape'), false)
})

test('a second press while the picture is on its way does nothing', async () => {
  let arrive = () => {}
  const slow = new Promise<PointSnapshotResult>((done) => {
    arrive = () => done(picture())
  })
  const { opened, points, pointAndAsk } = setup(() => slow)
  const asking = pointAndAsk.ask()

  await pointAndAsk.ask()
  arrive()
  await asking
  assert.equal(points.length, 1)
  assert.equal(opened.length, 1)
})

test('a failed capture opens the HUD to say so, and can be tried again', async () => {
  const results: PointSnapshotResult[] = [{ ok: false, error: 'no-display' }, picture()]
  const { opened, points, pointAndAsk } = setup(() => Promise.resolve(results.shift()!))

  await pointAndAsk.ask()
  assert.equal(pointAndAsk.send('Why?'), false)
  await pointAndAsk.retry()
  assert.deepEqual(points, [
    { x: 640, y: 412 },
    { x: 640, y: 412 },
  ])
  assert.deepEqual(
    opened.map((capture) => capture.picture.ok),
    [false, true],
  )
  assert.equal(pointAndAsk.send('Why?'), true)
})

test('a snapshot that throws is a failed capture', async () => {
  const { opened, pointAndAsk } = setup(() => Promise.reject(new Error('boom')))

  await pointAndAsk.ask()
  assert.deepEqual(opened[0]?.picture, { ok: false, error: 'failed' })
})

test('a saved preference reads back, and anything else is off with the default shortcut', () => {
  const read = (text: string) => pointPreference(() => text)
  const unset = { enabled: false, shortcut: POINT_SHORTCUT, target: 'new' }

  assert.deepEqual(read('{"enabled":true,"shortcut":"Shift+Command+Space","target":"bot-1"}'), {
    enabled: true,
    shortcut: 'Shift+Command+Space',
    target: 'bot-1',
  })
  assert.deepEqual(read('{"enabled":true}'), { ...unset, enabled: true })
  assert.deepEqual(read('{"enabled":"yes","shortcut":"F1","target":5}'), unset)
  assert.deepEqual(read('{"target":""}'), unset)
  for (const text of ['null', '5', '"on"', '[]', 'not json', '']) {
    assert.deepEqual(read(text), unset, text)
  }
  assert.deepEqual(
    pointPreference(() => {
      throw new Error('ENOENT')
    }),
    unset,
  )
})

test('a question for a Bot goes to it', async () => {
  const { delivered, pointAndAsk } = setup()

  await pointAndAsk.ask()
  assert.equal(pointAndAsk.send('Why?', { botId: 'bot-1' }), true)
  assert.deepEqual(delivered, [
    {
      prompt: 'Why?\n\nPointed at: Safari — "Pricing"',
      files: ['/pictures/point-1.jpg'],
      botId: 'bot-1',
    },
  ])
})

test('a target names a new task, the task open, or a Bot', () => {
  assert.deepEqual(pointTo('new', 'session-1'), {})
  assert.deepEqual(pointTo('current', 'session-1'), { sessionId: 'session-1' })
  // No task open any more: a new one.
  assert.deepEqual(pointTo('current', null), {})
  assert.deepEqual(pointTo('bot-1', 'session-1'), { botId: 'bot-1' })
})
