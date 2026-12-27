import assert from 'node:assert/strict'
import { test } from 'node:test'

import { gestureWindow } from './sidebar-gesture-target.ts'

const win = (name: string, x: number, visible = true, destroyed = false) => ({
  name,
  isDestroyed: () => destroyed,
  isVisible: () => visible,
  getBounds: () => ({ x, y: 0, width: 100, height: 100 }),
})

test('a background app sends the gesture to the window under the pointer', () => {
  const left = win('left', 0)
  const right = win('right', 200)

  assert.equal(gestureWindow([left, right], { x: 250, y: 50 }, null), right)
  assert.equal(gestureWindow([left, right], { x: 10, y: 50 }, null), left)
})

test('a focused window in front wins where windows overlap', () => {
  const back = win('back', 0)
  const front = win('front', 50)

  assert.equal(gestureWindow([back, front], { x: 60, y: 50 }, front), front)
  assert.equal(gestureWindow([back, front], { x: 60, y: 50 }, back), back)
})

test('a pointer outside every window falls back to the focused one, if any', () => {
  const only = win('only', 0)

  assert.equal(gestureWindow([only], { x: 500, y: 50 }, only), only)
  assert.equal(gestureWindow([only], { x: 500, y: 50 }, null), null)
})

test('hidden and destroyed windows never receive a gesture', () => {
  const hidden = win('hidden', 0, false)
  const gone = win('gone', 0, true, true)

  assert.equal(gestureWindow([hidden, gone], { x: 10, y: 50 }, null), null)
  assert.equal(gestureWindow([hidden, gone], { x: 10, y: 50 }, gone), null)
})
