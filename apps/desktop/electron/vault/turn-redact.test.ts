import assert from 'node:assert/strict'
import { test } from 'node:test'

import { redactTokens } from './turn-redact.ts'

// Made up; only their shape matters.
const jwt = (header: object) =>
  `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${'a'.repeat(20)}.${'b'.repeat(20)}`
const TOKENS = [
  jwt({ alg: 'HS256', typ: 'JWT' }),
  jwt({ alg: 'ES256', typ: 'JWT', kid: 'made-up' }),
  `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`,
]

test('each kind of token is replaced and the text around it is kept', () => {
  for (const before of ['', ' ', 'a'])
    for (const token of TOKENS)
      assert.equal(redactTokens(`${before}${token} done`), `${before}[redacted] done`)
})
