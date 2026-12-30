import assert from 'node:assert/strict'
import { test } from 'node:test'

import { redactCutShort, redactTokens } from './turn-redact.ts'

// Made up; only their shape matters.
const jwt = (header: object) =>
  `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${'a'.repeat(20)}.${'b'.repeat(20)}`
const TOKENS = [
  jwt({ alg: 'HS256', typ: 'JWT' }),
  jwt({ alg: 'ES256', typ: 'JWT', kid: 'k'.repeat(16) }),
  jwt({ alg: 'HS256', typ: 'JWT', kid: 'k'.repeat(300) }),
  `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`,
]

test('each kind of token is replaced and the text around it is kept', () => {
  for (const before of ['', ' ', 'a'])
    for (const token of TOKENS)
      assert.equal(redactTokens(`${before}${token} done`), `${before}[redacted] done`)
})

test('a token that follows a beginning cut short is replaced with it', () => {
  assert.equal(redactTokens(`eyJhbGciOiJIUzI1Ni${TOKENS[0]} done`), '[redacted] done')
})

test('a long run of token beginnings is read quickly and kept', () => {
  const run = 'eyJhbGciOiJIUzI1Ni'.repeat(20_000)

  for (const text of [run, `${run}.${run}`]) {
    const started = performance.now()

    assert.equal(redactTokens(text), text)
    assert.ok(performance.now() - started < 1000)
  }
})

test('a token cut short is replaced only where it ends the text', () => {
  const cut = 'eyJhbGciOiJIUzI1NiIsInR5'

  assert.equal(redactCutShort(`said ${cut}`), 'said [redacted]')
  assert.equal(redactCutShort(`said ${cut}.abc`), 'said [redacted]')
  for (const after of [' ', '\n', '"', '\u00a0', ' done'])
    assert.equal(redactCutShort(`said ${cut}${after}`), `said ${cut}${after}`)
})

test('a long run of token beginnings before the end of the text is read quickly', () => {
  const text = `${'eyJhbGciOiJIUzI1Ni'.repeat(20_000)} done`
  const started = performance.now()

  assert.equal(redactCutShort(text), text)
  assert.ok(performance.now() - started < 1000)
})
