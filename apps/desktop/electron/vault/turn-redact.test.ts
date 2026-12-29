import assert from 'node:assert/strict'
import { test } from 'node:test'

import { redactTokens } from './turn-redact.ts'

// Made up; only their shape matters.
const TOKENS = [
  `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'a'.repeat(20)}.${'b'.repeat(20)}`,
  `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`,
]

test('each token shape is replaced and the text around it is kept', () => {
  for (const before of ['', ' ', '\\n', '\x1B[31m', '\x1B[m'])
    for (const token of TOKENS)
      assert.equal(redactTokens(`${before}${token} done`), `${before}[redacted] done`)
})
