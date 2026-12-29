import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openField, openRuns, sealField } from './envelope.ts'

import type { Place } from './envelope.ts'

const KEY = Buffer.alloc(32, 0x55)
const AT: Place = {
  teamId: '64b5f1c2e4b0a1d2c3e4f501',
  kind: 'message',
  recordId: 'm-1',
  field: 'text',
}

test('a long message opens inside other text', () => {
  const plain = 'word '.repeat(1_200_000)
  const value = sealField(KEY, 1, AT, plain)

  assert.ok(
    openRuns(`see ${value} end`, (run) => openField(() => KEY, AT, run)) === `see ${plain} end`,
  )
})
