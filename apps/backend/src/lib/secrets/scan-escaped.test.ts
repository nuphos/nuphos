import { describe, expect, test } from 'bun:test'

import {
  findEmbeddedSecret,
  redactSecrets,
  redactSecretsSync,
  redactTokenShapes,
  redactTokenShapesSync,
} from './scan'
import { ESCAPE_SO_FAR } from './token-start'

// Fictional values in the shape of each token.
const TOKENS = {
  'aws-access-key-id': `AKIA${'A1B2'.repeat(4)}`,
  'posthog-key': `phx_${'a1B2'.repeat(9)}`,
  jwt: `eyJ${'a1B2'.repeat(6)}.eyJ${'c3D4'.repeat(9)}.${'e5F6'.repeat(10)}`,
  'nuphos-token': `nup_${'a1B2'.repeat(9)}`,
  'supabase-key': `sbp_${'a1b2'.repeat(10)}`,
  'github-token': `ghp_${'a1B2'.repeat(9)}`,
  'slack-token': `xoxb-${'1234567890-'.repeat(2)}${'a1B2'.repeat(6)}`,
  'instabox-api-key': `ibk_${'a1B2'.repeat(13)}`,
  'api-key': `sk-${'a1B2'.repeat(9)}`,
}
const SCANS = {
  redactSecretsSync,
  redactTokenShapesSync,
  redactTokenShapes,
  redactSecrets: async (text: string) => (await redactSecrets(text)).redacted,
}

describe.each(Object.entries(TOKENS))('a %s token', (kind, token) => {
  test.each(['a%3D', 'a%3d', 'a%2F', 'a%253D', 'a%0A'])('after %s in a URL', async (before) => {
    const url = `https://example.com/?next=${before}`

    for (const scan of Object.values(SCANS))
      expect(await scan(`${url}${token}%26b%3D1`)).toBe(`${url}[REDACTED:${kind}]%26b%3D1`)
    expect(await findEmbeddedSecret(url + token)).not.toBeNull()
  })

  test.each(['\n', '\r\n', '\t', '\f', '\b', '\v'])('after %j in JSON', async (before) => {
    const json = (value: string) => JSON.stringify({ out: `line${before}${value}${before}end` })

    for (const scan of Object.values(SCANS))
      expect(await scan(json(token))).toBe(json(`[REDACTED:${kind}]`))
    // A string that is itself JSON, as a tool's output often is.
    expect(redactTokenShapesSync(JSON.stringify(json(token)))).not.toContain(token)
  })

  test.each(['\u001b[32m', '\u001b[1;38;2;10;200;30m', '\u001b[K', '\u001b(B', '\u009b32m'])(
    'after the terminal code %j, raw and in JSON',
    async (code) => {
      const line = (value: string) => `key: ${code}${value}\u001b[0m end`

      for (const scan of Object.values(SCANS)) {
        expect(await scan(line(token))).toBe(line(`[REDACTED:${kind}]`))
        expect(await scan(JSON.stringify({ out: line(token) }))).toBe(
          JSON.stringify({ out: line(`[REDACTED:${kind}]`) }),
        )
      }
    },
  )

  test.each([String.raw`\u001b`, String.raw`\x1b`, String.raw`\033`, String.raw`\e`, '^['])(
    'after a color code whose escape is written %s',
    (escape) => {
      expect(redactTokenShapesSync(`${escape}[1;32m${token}${escape}[0m`)).toBe(
        `${escape}[1;32m[REDACTED:${kind}]${escape}[0m`,
      )
    },
  )

  test('is left alone where it only continues a word', () => {
    expect(redactTokenShapesSync(`word${token}`)).toBe(`word${token}`)
  })
})

test('a token is replaced whole when an underscore follows it', () => {
  const slackApp = `xapp-1-A0123456789-1234567890123-${'0123456789abcdef'.repeat(4)}`
  const tokens = [
    TOKENS['aws-access-key-id'],
    TOKENS['posthog-key'],
    TOKENS['github-token'],
    TOKENS['slack-token'],
    TOKENS['instabox-api-key'],
    slackApp,
  ]

  for (const token of tokens)
    expect(redactTokenShapesSync(`a ${token}_ b`)).toMatch(/^a \[REDACTED:[a-z-]+\]_ b$/)
})

test('ordinary escaped text stays as it is', async () => {
  for (const text of [
    'https://example.com/?next=%2Fdocs%2Fstart%3Fpage%3D2%26q%3Dtask-list',
    JSON.stringify({ out: 'one\nup_next\tsk-button\nxox\r\nph\nup to 100%25 done' }),
    String.raw`C:\new\backup\task-runner\bin and \u001b[32mgreen\u001b[0m`,
    '100%25 of nup_ and ghp_ prefixes, 50%ab',
    '\u001b[1;32mok\u001b[0m \u001b[31mtask-runner\u001b[0m \u001b[Ksk-button \u001b(Bph_x',
    'arr[0]ghp_x, a[12;3]xoxb-short, [32msk-learn, ^[a-z]+$',
  ]) {
    expect(redactTokenShapesSync(text)).toBe(text)
    expect(await redactTokenShapes(text)).toBe(text)
  }
})

// Each case is bounded by the test timeout, not a wall-clock check: a busy runner is several times
// slower, while a quadratic rescan of 200,000 pieces takes far longer than this.
test.each([
  String.raw`\neyJ`,
  '%3DeyJ',
  '%253Dnup_',
  '%25',
  '\\',
  'eyJ-',
  '\u001b[',
  '\u001b[1;32meyJ',
  '1;',
])(
  '%j repeated 200,000 times scans in linear time',
  (piece) => {
    redactTokenShapesSync(piece.repeat(200_000))
  },
  5_000,
)

test.each([
  String.raw`\u001b[32m`,
  String.raw`\u001b[1;38;2;10;200;30m`,
  String.raw`\u001b(B`,
  String.raw`\x1b[32m`,
])('reads %s as one escape', (code) => {
  expect(`a ${code} b`.match(ESCAPE_SO_FAR)).toEqual([code])
})
