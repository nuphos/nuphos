import { describe, expect, test } from 'bun:test'

import { redactStreamedUpdates } from '@/lib/claude-code-preview/streamed-token-redaction'

import { redactSecrets, redactSecretsSync, redactTokenShapes, redactTokenShapesSync } from './scan'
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
]

const NPMRC: [string, string] = ['npm', join('1a2b3c4d', '-', hex(12))]
const OAUTH_URL: [string, string] = ['github', join('legacy', hex(30))]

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

test.each([
  [`//registry.npmjs.org/:_authToken=${NPMRC[1]}`, NPMRC],
  [`https://${OAUTH_URL[1]}:x-oauth-basic@github.com/o/r`, OAUTH_URL],
])('a credential known by what surrounds it (%#)', (text, [, secret]) => {
  expect(redactTokenShapesSync(text)).not.toContain(secret)
  expect(redactTokenShapesIn({ output: text }).output).not.toContain(secret)
})
