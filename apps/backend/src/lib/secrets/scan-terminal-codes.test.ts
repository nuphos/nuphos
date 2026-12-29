import { describe, expect, test } from 'bun:test'

import { redactSecrets, redactSecretsSync, redactTokenShapes, redactTokenShapesSync } from './scan'
import { redactTokenShapesIn } from './scan-value'
import { codesIn, withoutCodes } from './terminal-codes'
import { body, CODES, KEYS } from './terminal-codes.fixture'

const RESET = '\u001b[0m'

const asJson = (value: string) => JSON.stringify(value)

/** Both scans of `text`, which have to agree. */
async function redacted(text: string): Promise<string> {
  const sync = redactTokenShapesSync(text)

  expect(await redactTokenShapes(text)).toBe(sync)

  return sync
}

describe.each(Object.entries(CODES))('a terminal code (%s)', (_name, code) => {
  test.each(KEYS)('%s: is not part of the key it stands in', async (kind, key) => {
    for (const at of [1, 3, 5, 12, key.length - 2]) {
      const split = `${key.slice(0, at)}${code}${key.slice(at)}`

      expect(await redacted(`use ${split} now`)).toBe(`use [REDACTED:${kind}] now`)
      expect(redactTokenShapesIn({ out: [`use ${split} now`] })).toEqual({
        out: [`use [REDACTED:${kind}] now`],
      })
      // The same text as JSON writes it, and JSON inside JSON.
      for (const encode of [asJson, (value: string) => asJson(asJson(value))])
        expect(await redacted(encode(split))).toBe(encode(`[REDACTED:${kind}]`))
    }
  })

  test('is not part of the name or the value of a field', async () => {
    const value = body(40)

    for (const text of [
      `aws_secret_access_key${code}=${code}${value}`,
      `aws_secret${code}_access_key = ${value}`,
      `"SecretAccessKey"${code}:${code} ${code}"${value}"`,
      `aws_session_token=${value.slice(0, 9)}${code}${value.slice(9)}`,
    ])
      for (const shown of [redactTokenShapesSync(text), await redactTokenShapes(text)])
        expect(shown).not.toContain(value.slice(12))
  })

  test('does not change text without a key', async () => {
    const text = `${code}12 passed${RESET}, ${code}sk-learn${RESET} and commit ${code}4ec2b0cfae5d${RESET}\n`
    const value = { out: text }

    expect(await redacted(text)).toBe(text)
    expect((await redactSecrets(text)).redacted).toBe(text)
    expect(redactTokenShapesIn(value)).toBe(value)
  })
})

test.each([CODES.color, CODES['color and erase, as grep prints it'], CODES.reset].map(String))(
  'a color may stand right after a word and in front of a key',
  async (code) => {
    const key = `ghp_${body(36)}`

    expect(await redacted(`token${code}${key} now`)).toBe(`token${code}[REDACTED:github-token] now`)
  },
)

test.each(['eNd of it', 'eXample', 'echo', 'eDited'])(
  'a word after a link’s closing mark with a doubled backslash stays whole (%s)',
  (word) => {
    const link = String.raw`\\u001b]8;;https://example.com/a\\u001b\\\\`
    const text = `${link}${word}`

    expect(withoutCodes(text, codesIn(text))).toBe(word)
  },
)

test.each(KEYS)('%s: every character may have its own color', async (kind, key) => {
  const colored = Array.from(key, (char) => `\u001b[38;5;214m${char}`).join('')

  expect(await redacted(`use ${colored}${RESET} now`)).toBe(
    `use \u001b[38;5;214m[REDACTED:${kind}]${RESET} now`,
  )
})

test('a colored password is replaced after its name', async () => {
  const text = `password${RESET}: \u001b[32mhunter2${RESET}secretVal`

  expect((await redactSecrets(text)).redacted).not.toContain('secretVal')
  expect(redactSecretsSync(text)).not.toContain('secretVal')
})

test('a key in the address of a link is replaced', async () => {
  const text = `\u001b]8;;https://example.com/?k=ghp_${body(36)}\u0007open\u001b]8;;\u0007`

  expect(await redacted(text)).toBe(
    '\u001b]8;;https://example.com/?k=[REDACTED:github-token]\u0007open\u001b]8;;\u0007',
  )
})

test('what only looks like a code does not hide the letters of a key', async () => {
  const key = `ghp_${body(36)}`

  for (const before of ['^[[', '^[(', String.raw`C:\a`.slice(0, 3), '\u001b', '\u001b['])
    expect(await redacted(`x ${before}${key} y`)).toBe(`x ${before}[REDACTED:github-token] y`)
})

test('a name in front of a key is replaced as much as it is without a code', async () => {
  const key = 'ghp_aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0zA3bC6'

  expect((await redactSecrets(`QWERTYUIO_${key} now`)).redacted).toBe('[REDACTED:github-token] now')
})
