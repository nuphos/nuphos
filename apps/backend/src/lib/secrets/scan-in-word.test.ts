import { describe, expect, test } from 'bun:test'

import { streamedKeyShapes } from '../claude-code-preview/streamed-keys.ts'

import { redactTokenShapesSync } from './scan-sync.ts'

// Made up; only their shape matters.
const jwt = (header: object) =>
  `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${'a'.repeat(20)}.${'b'.repeat(20)}`
const TOKENS = [
  ['jwt', jwt({ alg: 'HS256', typ: 'JWT' })],
  ['jwt', jwt({ alg: 'ES256', typ: 'JWT', kid: 'made-up' })],
  ['nuphos-token', `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`],
] as const
const BEFORE = ['', ' ', 'a', 'Z', '7', '-', 'a_', String.raw`\n`, '\u001b[32m']

/** What is shown of `pieces` that arrive one by one, with `between` done after each. */
function streamed(pieces: string[], interrupt = false) {
  let shown = ''
  const keys = streamedKeyShapes(
    (text) => {
      shown += text
    },
    (error) => {
      throw error
    },
  )

  for (const piece of pieces) {
    keys.push(piece)
    if (interrupt) keys.boundary()
  }
  keys.flush()

  return shown
}

describe.each(TOKENS)('a %s %s', (kind, token) => {
  test.each(BEFORE)('after %j is replaced and the text around it is kept', (before) => {
    const text = `${before}${token} done`

    expect(redactTokenShapesSync(text)).toBe(`${before}[REDACTED:${kind}] done`)
  })

  test.each(BEFORE)('after %j does not show when it arrives in two parts', (before) => {
    const text = `${before}${token} done`

    for (let cut = 1; cut < text.length; cut++) {
      const shown = streamed([text.slice(0, cut), text.slice(cut)])
      // Its first two letters may be the end of a word.
      const early = cut - before.length < 3 ? token.slice(0, Math.max(0, cut - before.length)) : ''

      expect([
        `${before}[REDACTED:${kind}] done`,
        `${before}${early}[REDACTED:${kind}] done`,
      ]).toContain(shown)
    }
  })

  test.each(BEFORE)('after %j does not show when something comes in the middle', (before) => {
    const text = `${before}${token} done`

    for (let cut = 1; cut < text.length; cut++)
      expect(streamed([text.slice(0, cut), text.slice(cut)], true)).not.toContain(token.slice(-24))
  })
})

// Every way to end pieces within the first characters of the text.
const OPENING_CHARS = 10
const cutsWithin = (text: string) =>
  Array.from({ length: 2 ** OPENING_CHARS }, (_, set) => {
    const ends = Array.from({ length: OPENING_CHARS }, (_, at) => at + 1).filter(
      (at) => set & (1 << (at - 1)),
    )

    return [...ends, text.length].map((end, piece) => text.slice(ends[piece - 1] ?? 0, end))
  })

test.each([
  ...TOKENS.flatMap(([kind, token]) =>
    ['', 'a', '7', '_'].map((before) => [kind, before, token] as const),
  ),
  // It does not begin inside a word.
  ...['', '_'].map((before) => ['api-key', before, `sk-Abcd${'Ef7'.repeat(12)}`] as const),
])('a %s after %j is replaced wherever other updates split its opening', (kind, before, token) => {
  const mark = `[REDACTED:${kind}] done`

  for (const pieces of cutsWithin(`${before}${token} done`)) {
    const shown = streamed(['see ', ...pieces], true)

    expect(shown).toEndWith(mark)
    // No more than what was cut off there.
    expect(`see ${before}${token.slice(0, OPENING_CHARS)}`).toStartWith(
      shown.slice(0, -mark.length),
    )
  }
})

describe.each(TOKENS)('a %s %s that is cut short', (kind, token) => {
  // What stands before its first dot is no secret.
  const known = token.indexOf('.') + 2

  test.each(BEFORE)('after %j is replaced where the text ends', (before) => {
    for (let end = known; end < token.length; end++)
      for (const interrupt of [false, true])
        expect(streamed([before + token.slice(0, end)], interrupt)).toBe(
          `${before}[REDACTED:${kind}]`,
        )
  })

  test('is replaced when it came in parts, and when other text follows', () => {
    for (let end = known; end < token.length; end++) {
      const cut = token.slice(0, end)

      // Its first two letters alone may be the end of a word.
      expect(streamed([`a${cut.slice(0, 3)}`, ...Array.from(cut.slice(3))])).toBe(
        `a[REDACTED:${kind}]`,
      )
      expect(streamed([cut, ' done'], true)).toBe(`[REDACTED:${kind}] done`)
    }
  })
})

describe.each(TOKENS.slice(0, 2))('a %s %s with a short last part', (kind, token) => {
  test.each(BEFORE)('after %j is replaced and the text around it is kept', (before) => {
    for (const length of [1, 2, 3]) {
      const short = token.slice(0, token.lastIndexOf('.') + 1 + length)

      expect(redactTokenShapesSync(`${before}${short} done`)).toBe(
        `${before}[REDACTED:${kind}] done`,
      )
    }
  })
})

const BEGINNING = 'eyJhbGciOiJIUzI1Ni'

test('a token with a long header, or after a beginning cut short, is replaced whole', () => {
  const long = jwt({ alg: 'HS256', typ: 'JWT', kid: 'k'.repeat(300) })

  for (const token of [long, BEGINNING + TOKENS[0][1]]) {
    expect(redactTokenShapesSync(`${token} done`)).toBe('[REDACTED:jwt] done')
    expect(streamed([`${token} done`])).toBe('[REDACTED:jwt] done')
  }
})

test('a long run of token beginnings is read quickly and kept', () => {
  const run = BEGINNING.repeat(20_000)
  const start = performance.now()

  for (const text of [`${run} done`, `${run}.${run} done`]) {
    expect(redactTokenShapesSync(text)).toBe(text)
    expect(streamed([text])).toBe(text)
  }
  expect(performance.now() - start).toBeLessThan(10_000)
})

test.each([
  'keyJsonParser.internal.parseValue',
  'they journey money menu apiKeyJoinHelper.prototype.build',
])('%s stays', (text) => {
  expect(redactTokenShapesSync(text)).toBe(text)
  for (let cut = 1; cut < text.length; cut++)
    expect(streamed([text.slice(0, cut), text.slice(cut)])).toBe(text)
})
