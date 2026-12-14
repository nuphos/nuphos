import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_FIT_PADDING, fitPadding, selectionAfter } from './reactFlow.ts'

// How React Flow 12 turned a unitless padding into pixels per side.
const v12Pixels = (fraction: number, viewport: number) =>
  Math.floor((viewport - viewport / (1 + fraction)) * 0.5)

// How React Flow 13 turns a percentage padding into pixels per side.
const v13Pixels = (padding: `${number}%`, viewport: number) =>
  Math.floor(viewport * parseFloat(padding) * 0.01)

// Both round down, and floating point can land either side of a whole pixel,
// so the two may differ by one pixel at exact boundaries.
test('fitPadding keeps the pixel padding React Flow 12 applied', () => {
  for (const fraction of [0.1, 0.15, 0.3]) {
    for (let viewport = 1; viewport <= 4000; viewport++) {
      const drift = Math.abs(
        v13Pixels(fitPadding(fraction), viewport) - v12Pixels(fraction, viewport),
      )

      assert.ok(drift <= 1, `fraction ${String(fraction)} at ${String(viewport)}px`)
    }
  }
})

test('the default padding matches React Flow 12', () => {
  assert.equal(DEFAULT_FIT_PADDING, fitPadding(0.1))
  assert.equal(v13Pixels(DEFAULT_FIT_PADDING, 1000), v12Pixels(0.1, 1000))
})

test('selectionAfter selects and deselects nodes from React Flow changes', () => {
  const none = new Set<string>()
  const one = selectionAfter(none, [{ type: 'select', id: 'a', selected: true }])

  assert.deepEqual([...one], ['a'])

  const swapped = selectionAfter(one, [
    { type: 'select', id: 'a', selected: false },
    { type: 'select', id: 'b', selected: true },
  ])

  assert.deepEqual([...swapped], ['b'])
  assert.deepEqual([...selectionAfter(swapped, [{ type: 'select', id: 'b', selected: false }])], [])
})

test('selectionAfter keeps the same set when nothing about selection changed', () => {
  const selected = new Set(['a'])

  assert.equal(
    selectionAfter(selected, [
      { type: 'position', id: 'a', position: { x: 1, y: 2 }, dragging: true },
      { type: 'select', id: 'a', selected: true },
      { type: 'select', id: 'b', selected: false },
    ]),
    selected,
  )
})
