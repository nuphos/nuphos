import assert from 'node:assert/strict'
import { test } from 'node:test'

import { partitionCallMessages } from './callTranscript.ts'

const msgs = (...ids: string[]) => ids.map((id) => ({ id }))

test('returns all messages untouched when no call is open or baseline is not captured yet', () => {
  const list = msgs('m1', 'm2')
  const inactive = partitionCallMessages(list, new Set(['m1']), false)

  assert.equal(inactive.visible, list)
  assert.equal(inactive.deferredCount, 0)

  const uncaptured = partitionCallMessages(list, undefined, true)

  assert.equal(uncaptured.visible, list)
  assert.equal(uncaptured.deferredCount, 0)
})

test('holds messages added after the pre-call baseline while keeping earlier history visible', () => {
  const baseline = new Set(['h1', 'h2'])
  const beforeSpeech = msgs('h1', 'h2')
  const idle = partitionCallMessages(beforeSpeech, baseline, true)

  assert.equal(idle.visible, beforeSpeech)
  assert.equal(idle.deferredCount, 0)

  const duringCall = msgs('h1', 'h2', 'v1', 'v2')
  const held = partitionCallMessages(duringCall, baseline, true)

  assert.deepEqual(
    held.visible.map((m) => m.id),
    ['h1', 'h2'],
  )
  assert.equal(held.deferredCount, 2)

  // Loading earlier messages prepends before h1 without exposing call-period messages.
  const withEarlier = msgs('h0', 'h1', 'h2', 'v1', 'v2')
  const paged = partitionCallMessages(withEarlier, baseline, true)

  assert.deepEqual(
    paged.visible.map((m) => m.id),
    ['h0', 'h1', 'h2'],
  )
  assert.equal(paged.deferredCount, 2)

  // Once the call ends, all messages expand immediately.
  const ended = partitionCallMessages(withEarlier, baseline, false)

  assert.equal(ended.visible, withEarlier)
  assert.equal(ended.deferredCount, 0)
})

test('holds all call-period messages when the chat was empty before the call or baseline scrolled past tail', () => {
  const emptyBaseline = new Set<string>()
  const fromEmpty = partitionCallMessages(msgs('v1', 'v2'), emptyBaseline, true)

  assert.deepEqual(fromEmpty.visible, [])
  assert.equal(fromEmpty.deferredCount, 2)

  const scrolledTail = partitionCallMessages(msgs('v10', 'v11'), new Set(['h1', 'h2']), true)

  assert.deepEqual(scrolledTail.visible, [])
  assert.equal(scrolledTail.deferredCount, 2)
})
