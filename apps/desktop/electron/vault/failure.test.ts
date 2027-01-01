import assert from 'node:assert/strict'
import { test } from 'node:test'

import { redactSentenceSync } from '../../../backend/src/lib/secrets/sentence.ts'

import { failureText } from './failure.ts'

const PLAIN = `e2e1.1.${'q7'.repeat(40)}`
const SPELLS_A_KEY = `${PLAIN}-ghp_${'Zx9Qa7Lm2'.repeat(4)}-${'q7'.repeat(4)}`

test('a failure is sealed again when what it is sealed as spells a key', () => {
  const envelopes = [SPELLS_A_KEY, PLAIN]

  assert.notEqual(redactSentenceSync(SPELLS_A_KEY), SPELLS_A_KEY)
  assert.equal(
    failureText('Internal error: Mateo ships on Friday', () => envelopes.shift() ?? ''),
    `Internal error: ${PLAIN}`,
  )
})

test('a failure is not sealed again and again', () => {
  let times = 0

  failureText('Mateo ships on Friday', () => {
    times += 1

    return SPELLS_A_KEY
  })
  assert.equal(times, 5)
})
