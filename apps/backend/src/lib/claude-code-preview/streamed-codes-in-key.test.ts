import { expect, test } from 'bun:test'

import { redactTokenShapesSync } from '@/lib/secrets/scan'
import { body, CODES, KEYS } from '@/lib/secrets/terminal-codes.fixture'

import { redactStreamedUpdates } from './streamed-token-redaction'

import type { OpenAbSessionUpdate } from './openab-acp-updates'

function streamed(chunks: string[]): string {
  let shown = ''
  const live = redactStreamedUpdates((update) => {
    if (update.kind === 'text') shown += update.text
  })

  for (const text of chunks) live.deliver({ kind: 'text', text })
  live.flush()

  return shown
}

const splits = (text: string) =>
  Array.from({ length: text.length - 1 }, (_, at) => [text.slice(0, at + 1), text.slice(at + 1)])

// Every split of a long key under every code takes a few seconds on a busy machine.
test.each(KEYS)(
  '%s: a key with a code in it is replaced wherever the text splits',
  (kind, key) => {
    for (const code of Object.values(CODES)) {
      const text = `use ${key.slice(0, 7)}${code}${key.slice(7)} now`

      for (const chunks of [...splits(text), Array.from(text)]) {
        // As with plain text, the first letter or dashes may already have been sent.
        const shown = streamed(chunks).replace(/^use (?:\w|-{1,4})(?=\[REDACTED)/, 'use ')

        expect(shown).toBe(`use [REDACTED:${kind}] now`)
      }
    }
  },
  30_000,
)

test.each(Object.entries(CODES))(
  'a named value with a code (%s) around it is replaced wherever the text splits',
  (_name, code) => {
    const value = body(40)
    const text = `aws_secret_access_key${code}=${code}${value} now`

    for (const chunks of [...splits(text), Array.from(text)])
      expect(streamed(chunks)).not.toContain(value.slice(1))
  },
)

test('colored text without a key arrives as it was, wherever it splits', () => {
  for (const code of Object.values(CODES)) {
    const text = `${code}12 passed\u001b[0m, 50% of C:\\new ^ ${code}sk-learn\u001b[0m\n`

    expect(redactTokenShapesSync(text)).toBe(text)
    for (const chunks of [...splits(text), Array.from(text)]) expect(streamed(chunks)).toBe(text)
  }
})

test('a key goes on after a link whose last backslash could begin another code', () => {
  const link = CODES.link!

  // `\x9`, `\e` and `\0` are also how a written-out code may begin.
  for (const next of ['x9', 'e7', '03', 'u0']) {
    const text = `use ghp_${body(16)}${link}${next}${body(18)} now`

    for (const chunks of [...splits(text), Array.from(text)])
      expect(streamed(chunks).replace(/^use g(?=\[)/, 'use ')).toBe(
        'use [REDACTED:github-token] now',
      )
  }
})

test('a long key is replaced when every character of it is colored', () => {
  const lines = Array.from({ length: 24 }, () => body(64)).join('\n')

  for (const [kind, key] of [
    ['jwt', `eyJ${body(33)}.${body(700)}.${body(342)}`],
    ['pem-private-key', `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`],
  ] as const) {
    const colored = Array.from(key, (char) => `\u001b[32m${char}\u001b[0m`).join('')
    const chunks = `use ${colored} now`.match(/[^]{1,50}/g) ?? []

    expect(colored.length).toBeGreaterThan(8192)
    expect(streamed(chunks)).toMatch(
      new RegExp(String.raw`^use \u001b\[32m\[REDACTED:${kind}\]\u001b\[0m now$`),
    )
  }
})

// Shown text is shortened before the next piece is read with it. What a code ends with stays.
test.each([
  ['a name begins with the last letter of a code', '\u001b[', 'aws_secret_access_key=', body(40)],
  ['a key begins with the last letter of a code', '\u001b[="g', 'hp_', body(36)],
  ['an escape begins with the last mark of a code', '^[[\\', 'nsbp_', body(40)],
  ['a code is all that parts a key from a word', 'word\\u001b[32mp', 'hx_', body(40)],
])('after long text, %s', (_name, before, opening, secret) => {
  const text = `${'some words '.repeat(12)}${before}${opening}${secret} now`

  for (const chunks of [...splits(text), Array.from(text)])
    expect(streamed(chunks)).not.toContain(secret.slice(1))
})

// What stands in front may be how a code or a title begins, which something else then ends.
test.each([String.raw`use ghp_${body(36)}\e`, 'use \u001b^x'])(
  'a key that begins after something else came in between is replaced',
  (before) => {
    const key = `phx_${body(40)}`
    let shown = ''
    const live = redactStreamedUpdates((update) => {
      if (update.kind === 'text') shown += update.text
    })

    live.deliver({ kind: 'text', text: before })
    live.deliver({ kind: 'agent', update: { kind: 'thought', text: 'a thought' } })
    for (const text of key) live.deliver({ kind: 'text', text })
    live.flush()

    expect(shown).toEndWith('[REDACTED:posthog-key]')
  },
)

const HEX = '4f0c9b27d1e8a35b6c7d90f1e2a3b4c5d6e7f809'
const TOKEN = `ghp_${body(36)}`
const OTHER = `phx_${body(40)}`
const after = (length: number) => `\u001b]${'a'.repeat(length)}\\`

// The pieces of the text, each followed by another update, and what may be shown of it.
test.each([
  [
    'the address that tells it is a token',
    [`https://${HEX}:x-`, 'oauth-basic@github.com'],
    'https://[REDACTED:github-token]:x-oauth-basic@github.com',
  ],
  [
    'an address that was shown before the end tells it is a token',
    ['https:', `//${HEX}:x-oauth-`, 'basic@github.com'],
    `https://${HEX}:x-oauth-[REDACTED:github-token]:x-oauth-basic@github.com`,
  ],
  [
    'its first letters, right after how a code begins',
    [`${'q'.repeat(58)}^[[${TOKEN.slice(0, 4)}`, TOKEN.slice(4)],
    `${'q'.repeat(58)}^[[ghp_[REDACTED:github-token]`,
  ],
  [
    'nothing, after a title that does not end',
    [`${after(80)}aws_secret_access_key=${body(40)}`],
    `${after(80)}aws_secret_access_key=[REDACTED:aws-secret]`,
  ],
  [
    'its first letter, after a color',
    ['\u001b[0m', 'p', OTHER.slice(1, 8), OTHER.slice(8)],
    '\u001b[0mp[REDACTED:posthog-key]',
  ],
  [
    'nothing, after more codes than are waited for',
    ['see sk-i', `x${'\u001b[m'.repeat(2800)}\u001b]0;key ${TOKEN}\u0007`, 'done'],
    `see sk-ix${'\u001b[m'.repeat(2800)}\u001b]0;key [REDACTED:github-token]\u0007done`,
  ],
])('a key is replaced when another update comes after %s', (_name, pieces, expected) => {
  const between: OpenAbSessionUpdate[] = [
    { kind: 'agent', update: { kind: 'steering', id: 's', text: 'Wait.' } },
    { kind: 'agent', update: { kind: 'thought', text: 'Hm.' } },
    {
      kind: 'agent',
      update: { kind: 'tool', toolCallId: 't', title: 'Read', status: 'completed' },
    },
  ]

  for (const update of between) {
    let shown = ''
    const live = redactStreamedUpdates((sent) => {
      if (sent.kind === 'text') shown += sent.text
    })

    for (const text of pieces) {
      live.deliver({ kind: 'text', text })
      live.deliver(update)
    }
    live.flush()

    expect(shown).toBe(expected)
  }
})

test('what comes after a key that was shown is not repeated when another key begins there', () => {
  const id = 'AKIAMRNM3G\u200e2WVFURCRBQ'

  expect(streamed([id, '\u200d\u200en', `pm_${body(36)}`])).toBe(
    `${id}\u200d\u200en[REDACTED:aws-access-key-id]\u200d\u200e[REDACTED:npm]`,
  )
})
