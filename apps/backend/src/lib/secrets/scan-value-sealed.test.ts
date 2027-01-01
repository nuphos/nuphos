import { expect, test } from 'bun:test'

import { redactSecrets } from './scan'
import { sealedSpans } from './scan-merge'
import { redactSecretsSync } from './scan-sync'
import { redactTokenShapesIn } from './scan-value'
import { body } from './terminal-codes.fixture'

const KEY = `ghp_${body(36)}`
const MARK = '[REDACTED:github-token]'
// Ciphertext that happens to spell a key, at a word's start and joined to a name.
const SEALED = `e2e1.1.${'q7'.repeat(30)}-${KEY}-${'z9'.repeat(10)}_${KEY}`
const SEALED_TWICE = `${SEALED}e2e1.12.${'Zz0_-'.repeat(12)}`

test('sealed strings stay byte for byte next to plain ones that are redacted', () => {
  const value = (key: string) => ({
    sealed: SEALED,
    plain: `see ${key}`,
    named: `MY_${key}`,
    nested: { list: [SEALED_TWICE, `x ${key}`, { deeper: SEALED, count: 3, none: null }] },
  })

  expect(redactTokenShapesIn(value(KEY), true)).toEqual(value(MARK))
})

test('a value with only sealed strings and plain words is unchanged', () => {
  const value = { sealed: SEALED, list: [SEALED_TWICE, 'words'] }

  expect(redactTokenShapesIn(value, true)).toEqual(value)
})

test.each([
  ['text before it', `see ${SEALED}`],
  ['text after it', `${SEALED} end`],
  ['a line break after it', `${SEALED}\n`],
  ['a dot and a key after it', `${SEALED}.${KEY}`],
  ['no version', SEALED.replace('e2e1.1.', 'e2e1.')],
  ['version 0', SEALED.replace('e2e1.1.', 'e2e1.0.')],
  ['another prefix', SEALED.replace('e2e1', 'e2e2')],
  ['too few characters', `e2e1.1.${KEY}`],
])('what only looks sealed is redacted: %s', (_, text) => {
  const [shown] = redactTokenShapesIn([text], true)

  expect(shown).not.toContain(KEY)
})

// Any 32 different characters read as random.
const RANDOM = Buffer.from(Array.from({ length: 60 }, (_, i) => (i * 37) % 256)).toString(
  'base64url',
)
const PLAIN = `e2e1.1.${RANDOM}`

test.each([
  ['after a phrase', `The cap on this API key ${PLAIN}`],
  ['after a name', `{"token":"${PLAIN}","password": '${PLAIN}', secret=${PLAIN}, x}`],
  ['after a flag', `run --token ${PLAIN} --password="${PLAIN}"`],
  ['after a header', `Authorization: Bearer ${PLAIN}`],
  ['in a path', `${PLAIN}/codex ENOENT`],
])('a sealed value is no secret for the words beside it: %s', async (_, text) => {
  expect(redactSecretsSync(text)).toBe(text)
  expect((await redactSecrets(text)).redacted).toBe(text)
})

test('what stands beside a sealed value is still redacted', () => {
  for (const words of ['hunter22', '密碼很長', '!@#$%^&*']) {
    for (const text of [
      `"password":"${words} ${PLAIN} ${words}"`,
      `password="${PLAIN}/${words}"`,
      `password=${PLAIN}.${words}`,
      `password=${PLAIN}, token=hunter22${words}`,
    ]) {
      const shown = redactSecretsSync(text)

      expect(shown).toContain(PLAIN)
      expect(shown.replace(PLAIN, '')).not.toContain(words)
    }
  }
  const random = RANDOM.slice(8, 48)
  const shown = redactSecretsSync(`${PLAIN}/${random}`)

  expect(shown).toContain(PLAIN)
  expect(shown.replace(PLAIN, '')).not.toContain(random)
})

test('a team without encryption has the same strings redacted', () => {
  const { sealed } = redactTokenShapesIn({ sealed: SEALED }, false)

  expect(sealed).not.toContain(KEY)
})

test('sealed text is found whatever its length', () => {
  const long = `e2e1.1.${'A'.repeat(11_000_000)}`

  expect(sealedSpans(`see ${long} end`)).toEqual([[4, 4 + long.length]])
  // Too short to be an envelope: the next header does not count towards its length.
  expect(sealedSpans(`e2e1.1.${'A'.repeat(57)}e2e1.`)).toEqual([])
})
