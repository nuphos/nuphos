import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SIDEBAR_PAGES, swipeDestination } from './swipe-gesture.ts'

test('small sideways jitter returns to the current page', () => {
  assert.equal(swipeDestination(0, -8, 248, 0.1), 0)
  assert.equal(swipeDestination(1, 8, 248, 0.1), 1)
})
test('an intentional short flick selects the adjacent page on release', () => {
  assert.equal(swipeDestination(0, -20, 248, -0.8), 1)
  assert.equal(swipeDestination(1, 20, 248, 0.8), 0)
})
test('slow swipes use distance and cannot pass the first or last page', () => {
  assert.equal(swipeDestination(0, -45, 248), 1)
  assert.equal(swipeDestination(1, 45, 248), 0)
  assert.equal(swipeDestination(0, 120, 248), 0)
  assert.equal(swipeDestination(1, -120, 248), 2)
  assert.equal(swipeDestination(2, -120, 248), 3)
  assert.equal(swipeDestination(3, -120, 248), 3)
})
test('Boards is the last page: a swipe past it stays, a swipe back reaches the Inbox', () => {
  assert.equal(SIDEBAR_PAGES.at(-1), 'boards')
  assert.equal(swipeDestination(2, -45, 248), 3)
  assert.equal(swipeDestination(3, 120, 248), 2)
})
