import { expect, test } from 'bun:test'

import { findNuphosSecrets } from '@/lib/secrets/nuphos-rule'
import { findTokenShapesSync } from '@/lib/secrets/scan-sync'

import { logRedactionFailure } from './redaction-failure'
import { streamedKeyShapes } from './streamed-keys'

import type { NuphosFinding, ShapesInText } from '@/lib/secrets/shapes-in-text'

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
// What may stand between two keys. The first letters of another key are among them.
const JOINTS = [
  ...['_', 'KEY_', 'my_', '__', 'a', '-', ' ', '\n', '=', 'see ', 'test_npm_', '_gh', '_sk', '_nu'],
  ...['foo_nu', '_AK', '\u200b', '\u001b[31m', '\u001b[0m', String.raw`\n`, '%3D'],
]

/** The same numbers on every run. */
function randomFrom(seed: number) {
  let state = seed
  const below = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647

    return state % limit
  }
  const pick = <T>(from: ArrayLike<T>) => from[below(from.length)]!
  const body = (length: number) => Array.from({ length }, () => pick(LETTERS)).join('')

  return { below, pick, body }
}

type Random = ReturnType<typeof randomFrom>

// Fictional values in the shape of each key.
const KEYS: ((random: Random) => string)[] = [
  ({ body }) => `ghp_${body(36)}`,
  ({ body }) => `ghs_12_eyJ${body(12)}.${body(20)}.${body(20)}`,
  ({ body }) => `AKIA${body(16).toUpperCase()}`,
  ({ body }) => `sk-${body(30)}`,
  ({ body }) => `sk-proj-${body(20)}_${body(20)}`,
  ({ body }) => `eyJ${body(12)}.${body(20)}.${body(20)}`,
  ({ body }) => `xoxb-${body(12)}-${body(12)}`,
  ({ body }) => `npm_${body(36)}`,
  ({ body }) => `sb_secret_${body(24)}`,
]

function joinedKeys(random: Random): string {
  const parts = Array.from({ length: 1 + random.below(4) }, () => {
    const key = random.below(5) ? random.pick(KEYS)(random) : ''

    return random.pick(JOINTS) + key
  })

  return parts.join('') + random.pick(JOINTS)
}

/** `text` in pieces; null where another update comes in between, often in front of a JWT. */
function inPieces(text: string, random: Random): (string | null)[] {
  const pieces: (string | null)[] = []

  for (const part of text.split(/(?=eyJ)/)) {
    if (random.below(2)) pieces.push(null)
    for (let at = 0; at < part.length;) {
      const end = at + 1 + random.below(random.pick([2, 8, 40, 200]))

      pieces.push(part.slice(at, end))
      if (!random.below(20)) pieces.push(null)
      at = end
    }
  }

  return pieces
}

function streamed(pieces: (string | null)[], readings?: boolean[]): string {
  let shown = ''
  const live = streamedKeyShapes(
    (text) => {
      shown += text
    },
    logRedactionFailure,
    readings,
  )

  for (const piece of pieces) {
    if (piece === null) live.boundary()
    else live.push(piece)
  }
  live.flush()

  return shown
}

/** Whether `shown` has a part of `text` that `before` does not have. */
function showsMore(text: string, before: string, shown: string): boolean {
  const parts = Array.from({ length: Math.max(0, text.length - 4) }, (_, at) =>
    text.slice(at, at + 5),
  )

  return parts.some((part) => shown.includes(part) && !before.includes(part))
}

test('a stream that looks for keys after a name shows nothing that is replaced without that', () => {
  const random = randomFrom(20_261)
  let once = 0

  for (let round = 0; round < 600; round++) {
    const text = joinedKeys(random)
    const pieces = inPieces(text, random)
    const without = streamed(pieces, [false])

    if (showsMore(text, without, streamed(pieces)))
      expect({ pieces, shown: streamed(pieces) }).toEqual({ pieces, shown: without })
    if (showsMore(text, without, streamed(pieces, [true]))) once++
  }
  // One reading alone does show more for some of these texts, so the check above can fail.
  expect(once).toBeGreaterThan(0)
})

test('a JWT after the start of a key joined to a name is replaced as it is without the name', () => {
  const { body } = randomFrom(7)
  const jwt = `eyJ${body(12)}.${body(20)}.${body(20)}`
  const before = `KEY_sk-proj-${body(20)}_${body(20)}foo_nu`
  let once = 0

  for (let first = 1; first < before.length; first += 3)
    for (let second = 1; second <= jwt.length; second++) {
      const pieces = [
        ...[before.slice(0, first), before.slice(first), null],
        ...[jwt.slice(0, second), jwt.slice(second), ' now'],
      ]

      expect(streamed(pieces)).not.toContain(jwt.slice(-20))
      if (streamed(pieces, [true]).includes(jwt.slice(-20))) once++
    }
  expect(once).toBeGreaterThan(0)
})

test('whole text is replaced wherever it is without looking for keys after a name', () => {
  const random = randomFrom(48)
  const covered = (findings: NuphosFinding[], length: number) => {
    const chars = new Uint8Array(length)

    for (const { range } of findings) chars.fill(1, ...range)

    return chars
  }

  for (let round = 0; round < 1_500; round++) {
    const text = joinedKeys(random)

    for (const contextual of [false, true]) {
      const without = findNuphosSecrets(text, { contextual, unjoined: true })
      const chars = covered(findNuphosSecrets(text, { contextual }), text.length)

      expect(covered(without, text.length).every((char, at) => !char || chars[at])).toBe(true)
    }
  }
})

test('both ways of reading a text find the same when they share what they have in common', () => {
  const random = randomFrom(91)

  for (let round = 0; round < 1_500; round++) {
    const text = joinedKeys(random)
    const shapesIn: ShapesInText = { found: new Map(), starts: new Map(), arriving: new Map() }
    const order = random.below(2) ? [true, false] : [false, true]

    for (const joined of [...order, ...order])
      expect(findTokenShapesSync(text, joined, shapesIn)).toEqual(findTokenShapesSync(text, joined))
  }
})
