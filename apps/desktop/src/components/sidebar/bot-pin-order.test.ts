import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bubbleSpan, pinBeforeAt, previewPinOrder, pinGridColumns } from './bot-pin-order.ts'

test('default sidebar fits three compact centered pins', () => {
  assert.equal(pinGridColumns(248 - 20), 3)
  assert.equal(pinGridColumns(220 - 20), 2)
  assert.equal(pinGridColumns(380 - 20), 3)
})
test('row-first drop positions support insertion, append and a stable dragged placeholder', () => {
  const boxes = [
    { key: 'a', left: 0, top: 0, width: 68, height: 80 },
    { key: 'b', left: 72, top: 0, width: 68, height: 80 },
    { key: 'c', left: 144, top: 0, width: 68, height: 80 },
  ]

  assert.equal(pinBeforeAt(boxes, 'new', 80, 40), 'b')
  assert.equal(pinBeforeAt(boxes, 'new', 205, 40), null)
  assert.equal(pinBeforeAt(boxes, 'b', 100, 40), undefined)
})
test('preview inserts the actual bot before release and reordering does not duplicate it', () => {
  const a = { key: 'a' },
    b = { key: 'b' },
    c = { key: 'c' }

  assert.deepEqual(previewPinOrder([a, b], c, 'a'), [c, a, b])
  assert.deepEqual(previewPinOrder([a, b, c], c, 'b'), [a, c, b])
  assert.deepEqual(previewPinOrder([a, b, c], c, undefined), [a, b, c])
  assert.deepEqual(previewPinOrder([a, b], c, null), [a, b, c])
})

test('a bubble borrows free neighbours in its row and never a marked one', () => {
  // Free on both sides: three columns, its own in the middle.
  assert.deepEqual(bubbleSpan([undefined, 'bubble', undefined], 1, 3, 68), {
    before: 72,
    width: 212,
  })
  // A dot or error mark keeps its column; the row's edge ends the span.
  assert.deepEqual(bubbleSpan(['mark', 'bubble', 'mark'], 1, 3, 68), { before: 0, width: 68 })
  assert.deepEqual(bubbleSpan(['bubble', undefined, 'mark'], 0, 3, 68), {
    before: 0,
    width: 140,
  })
  // An empty cell after the last pin lends too.
  assert.deepEqual(bubbleSpan(['mark', 'bubble'], 1, 3, 68), { before: 0, width: 140 })
  // The next row is not a neighbour.
  assert.deepEqual(bubbleSpan(['mark', 'mark', 'bubble', undefined], 2, 3, 68), {
    before: 0,
    width: 68,
  })
})

test('a bubble may use the free room either side of a grid narrower than the shelf', () => {
  // Two pins centred on a three-column shelf: 36px free on each side.
  assert.deepEqual(bubbleSpan(['bubble', undefined], 0, 2, 68, 36), { before: 36, width: 176 })
  assert.deepEqual(bubbleSpan([undefined, 'bubble'], 1, 2, 68, 36), { before: 72, width: 176 })
  // A marked neighbour still keeps its column.
  assert.deepEqual(bubbleSpan(['bubble', 'mark'], 0, 2, 68, 36), { before: 36, width: 104 })
})

test('two bubbles share the free column between them half and half', () => {
  const faces = ['bubble', undefined, 'bubble'] as const

  assert.deepEqual(bubbleSpan([...faces], 0, 3, 68), { before: 0, width: 102 })
  assert.deepEqual(bubbleSpan([...faces], 2, 3, 68), { before: 34, width: 102 })
})
