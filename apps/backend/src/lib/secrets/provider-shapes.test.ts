import { describe, expect, test } from 'bun:test'

import { redactStreamedUpdates } from '@/lib/claude-code-preview/streamed-token-redaction'

import {
  findEmbeddedSecret,
  redactSecrets,
  redactSecretsSync,
  redactTokenShapes,
  redactTokenShapesSync,
} from './scan'
import { redactTokenShapesIn } from './scan-value'

import type { OpenAbSessionUpdate } from '@/lib/claude-code-preview/openab-acp-updates'

// Fake keys, assembled here so that no scanner takes this file for a leak.
const LETTERS = 'AbCdEfGhIjKlMnOpQrStUvWxYz'
const chars = (length: number) => LETTERS.repeat(20).slice(0, length)
const digits = (length: number) => '1234567890'.repeat(20).slice(0, length)
const hex = (length: number) => 'a1b2c3d4e5'.repeat(20).slice(0, length)
const mixed = (length: number) => 'aB3dE6gH9j'.repeat(30).slice(0, length)
const join = (...parts: string[]) => parts.join('')

const KEYS: [string, string][] = [
  ['npm', join('npm', '_', mixed(36))],
  ['sendgrid', join('SG', '.', mixed(22), '.', mixed(43))],
  [
    'slack-token',
    join('https://hooks.slack', '.com/services/T', digits(9), '/B', digits(9), '/', mixed(24)),
  ],
  ['slack-token', join('xapp', '-1-', mixed(10), '-', digits(12), '-', mixed(32))],
  ['slack-token', join('xoxo', '-', digits(12), '-', mixed(24))],
  ['shopify', join('shpat', '_', mixed(32))],
  ['linear', join('lin_api', '_', mixed(40))],
  ['huggingface', join('hf', '_', chars(34))],
  ['vercel', join('vcp', '_', mixed(24))],
  ['groq', join('gsk', '_', mixed(52))],
  ['gitlab', join('glpat', '-', mixed(20))],
  ['docker', join('dckr_pat', '_', mixed(27))],
  ['figma', join('figd', '_', mixed(40))],
  ['grafana', join('glc', '_', mixed(40))],
  ['grafana', join('glsa', '_', mixed(32), '_', hex(8))],
  ['stripe', join('sk_live', '_', mixed(24))],
  ['stripe', join('rk_test', '_', mixed(24))],
  ['1password', join('ops', '_ey', mixed(120), 'fQ')],
  ['cloudflare', join('cfut', '_', mixed(40), hex(8))],
  ['databricks', join('dapi', hex(32))],
  ['hashicorp-vault', join('hvs', '.', mixed(95))],
  ['hashicorp-vault', join('hvb', '.', mixed(140))],
  ['notion', join('ntn', '_', digits(11), mixed(35))],
  ['tailscale', join('tskey', '-auth-', mixed(12), '-', mixed(32))],
  ['github-token', join('github', '_pat_', mixed(82))],
  ['github-token', join('ghs', '_', digits(6), '_eyJ', mixed(20), '.', mixed(30), '.', mixed(30))],
  ['xai', join('xai', '-', mixed(80))],
  ['xai', join('xai', '-token-', mixed(80))],
  ['google-api-key', join('AIza', 'Sy', mixed(33))],
  ['google-api-key', join('AQ', '.Ab', mixed(50))],
]

/** What comes out of `text` streamed in two pieces, the first `at` characters long. */
function streamed(text: string, at: number): string {
  let shown = ''
  const live = redactStreamedUpdates((update: OpenAbSessionUpdate) => {
    if (update.kind === 'text') shown += update.text
  })

  live.deliver({ kind: 'text', text: text.slice(0, at) })
  live.deliver({ kind: 'text', text: text.slice(at) })
  live.flush()

  return shown
}

/** What comes out of `text` streamed `size` characters at a time. */
function chunked(text: string, size: number): string {
  let shown = ''
  const live = redactStreamedUpdates((update: OpenAbSessionUpdate) => {
    if (update.kind === 'text') shown += update.text
  })

  for (let at = 0; at < text.length; at += size)
    live.deliver({ kind: 'text', text: text.slice(at, at + size) })
  live.flush()

  return shown
}

describe.each(KEYS)('a %s key (%#)', (kind, key) => {
  const text = `use ${key} now`
  const redacted = `use [REDACTED:${kind}] now`

  test('is redacted by every scan of a whole text', async () => {
    expect((await redactSecrets(text)).redacted).toBe(redacted)
    expect(await redactTokenShapes(text)).toBe(redacted)
    expect(redactSecretsSync(text)).toBe(redacted)
    expect(redactTokenShapesSync(text)).toBe(redacted)
    expect(redactTokenShapesIn({ output: [text] })).toEqual({ output: [redacted] })
  })

  test('is replaced in a stream wherever it is cut', () => {
    // One letter alone is not taken for the start of a key, so it may go out ahead of the marker.
    const expected = [redacted, `use ${key[0] ?? ''}[REDACTED:${kind}] now`]

    for (let at = 1; at < text.length; at++) expect(expected).toContain(streamed(text, at))
  })
})

// The preset reports these only in a file it knows by name, which no scan here is told.
test.each([
  '//registry.npmjs.org/:_authToken=YOUR_TOKEN_HERE',
  'const line = `_authToken=config.npmToken`',
  'git remote add o https://${GITHUB_TOKEN}:x-oauth-basic@github.com/o/r',
  '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
  'this._authToken=options.token;',
  'const _authToken=this.sessionTokenFromStore2;',
  '//registry.npmjs.org/:_authToken=your-npm-token-v2-goes-here',
  'commit 0123456789abcdef0123456789abcdef01234567: x-oauth-basic',
  'xai-grok-4-fast-reasoning-with-a-very-long-model-name',
  'set it to xai-... or AIza..., see FAQ.Abstract',
])('leaves text that holds no key as it is (%#)', async (text) => {
  expect(redactTokenShapesSync(text)).toBe(text)
  expect(await findEmbeddedSecret(text)).toBeNull()
})

test.each([
  join(hex(8), '-', hex(4), '-', hex(4), '-', hex(4), '-', hex(12)),
  join(mixed(43), '='),
])('an .npmrc token is replaced whole or streamed (%#)', async (value) => {
  for (const quote of ['', '"']) {
    const name = `//registry.npmjs.org/:_authToken=${quote}`
    const text = `${name}${value}${quote}\n`
    const redacted = `${name}[REDACTED:npm]${quote}\n`

    expect(await redactTokenShapes(text)).toBe(redacted)
    expect(redactTokenShapesSync(text)).toBe(redacted)
    for (let at = 1; at < text.length; at++) expect(streamed(text, at)).toBe(redacted)
  }
})

test('a hex token used as the user of a git URL is redacted', async () => {
  const url = (user: string) => `https://${user}:x-oauth-basic@github.com/o/r`

  expect(await redactTokenShapes(url(hex(40)))).toBe(url('[REDACTED:github-token]'))
  expect(redactTokenShapesSync(url(hex(40)))).toBe(url('[REDACTED:github-token]'))

  const text = `see ${url(hex(40))} now`
  const redacted = `see ${url('[REDACTED:github-token]')} now`

  for (let at = 1; at < text.length; at++) expect(streamed(text, at)).toBe(redacted)
  for (let size = 1; size <= 8; size++) expect(chunked(text, size)).toBe(redacted)
})
