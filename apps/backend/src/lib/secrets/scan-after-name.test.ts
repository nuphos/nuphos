import { describe, expect, test } from 'bun:test'

import { redactStreamedUpdates } from '@/lib/claude-code-preview/streamed-token-redaction'

import { redactSecrets, redactSecretsSync, redactTokenShapes, redactTokenShapesSync } from './scan'

// Fictional values in the shape of each key.
const body = (length: number) => 'Zx9Qa7Lm2'.repeat(Math.ceil(length / 9)).slice(0, length)
const hex = (length: number) => '0a1b2c3d4e5f'.repeat(Math.ceil(length / 12)).slice(0, length)

const KEYS: [kind: string, key: string][] = [
  ['aws-access-key-id', `AKIA${body(16).toUpperCase()}`],
  ['aws-secret', `IQoJb3JpZ2lu${body(80)}`],
  ['posthog-key', `phx_${body(40)}`],
  ['jwt', `eyJ${body(20)}.${body(60)}.${body(43)}`],
  ['nuphos-token', `nus_${body(32)}`],
  ['nuphos-token', `nup_${body(32)}`],
  ['supabase-key', `sbp_${body(40)}`],
  ['supabase-key', `sb_secret_${body(22)}_${body(8)}`],
  ['github-token', `ghp_${body(36)}`],
  ['github-token', `ghs_${body(36)}`],
  ['github-token', `ghs_123456_eyJ${body(20)}.${body(60)}.${body(43)}`],
  ['github-token', `github_pat_${body(82)}`],
  ['slack-token', `xoxb-1234567890-${body(24)}`],
  ['instabox-api-key', `ibk_${body(52)}`],
  ['api-key', `sk-${body(32)}`],
  ['openai', `sk-proj-${body(48)}`],
  ['anthropic', `sk-ant-api03-${body(48)}`],
  ['openrouter', `sk-or-v1-${hex(64)}`],
  ['npm', `npm_${body(36)}`],
  ['sendgrid', `SG.${body(22)}.${body(43)}`],
  ['shopify', `shpat_${hex(32)}`],
  ['linear', `lin_api_${body(40)}`],
  ['huggingface', `hf_${body(34)}`],
  ['vercel', `vcp_${body(40)}`],
  ['groq', `gsk_${body(52)}`],
  ['gitlab', `glpat-${body(20)}`],
  ['docker', `dckr_pat_${body(27)}`],
  ['figma', `figd_${body(40)}`],
  ['grafana', `glsa_${body(32)}_${hex(8)}`],
  ['stripe', `sk_live_${body(24)}`],
  ['databricks', `dapi${hex(32)}`],
  ['notion', `ntn_12345678901${body(35)}`],
  ['tailscale', `tskey-auth-${body(17)}-${body(32)}`],
]

function streamed(pieces: string[]): string {
  let shown = ''
  const live = redactStreamedUpdates((update) => {
    if (update.kind === 'text') shown += update.text
  })

  for (const text of pieces) live.deliver({ kind: 'text', text })
  live.flush()

  return shown
}

describe.each(KEYS)('%s: a key joined to a name by an underscore', (kind, key) => {
  test.each(['KEY_', 'my_key_', 'key2_', '__', '_'])('%s', async (name) => {
    const whole = `use ${name}${key} for this.`
    const redacted = `use ${name}[REDACTED:${kind}] for this.`

    expect(redactTokenShapesSync(whole)).toBe(redacted)
    expect(await redactTokenShapes(whole)).toBe(redacted)
    expect((await redactSecrets(whole)).redacted).not.toContain(key.slice(-12))
    expect(streamed([whole])).toBe(redacted)
    expect(streamed(Array.from(whole))).not.toContain(key.slice(-12))
  })

  test('is replaced wherever the text is split', () => {
    const before = 'use KEY_'
    const whole = `${before}${key} for this.`

    for (let at = 1; at < whole.length; at++) {
      const shown = streamed([whole.slice(0, at), whole.slice(at)])
      // A piece that ends on the first letter has already sent it.
      const first = at === before.length + 1 ? key.slice(0, 1) : ''

      expect(shown).toBe(`${before}${first}[REDACTED:${kind}] for this.`)
    }
  })
})

test('names that hold the first letters of a key stay readable', async () => {
  for (const text of [
    'test_npm_install_runs_before_the_build_and_after_the_checkout',
    'check_sb_secret_is_never_shown_in_the_log_output',
    'the_nup_prefix_and_nus_prefix_are_both_accepted_here',
    'read_lin_api_response_and_return_every_issue_of_the_team',
    'user_data_api task_sk-learn-pipeline my_gh_token MY_SG.name old_sk-admin-sidebar-navigation',
    // Inside a word it is not the start of a key.
    `task-${'a'.repeat(4)}ghp_${body(36)}`,
  ]) {
    expect(redactTokenShapesSync(text)).toBe(text)
    expect(streamed([text])).toBe(text)
    expect(streamed(Array.from(text))).toBe(text)
  }
  expect(await redactTokenShapes('test_npm_install_runs_before_the_build')).toBe(
    'test_npm_install_runs_before_the_build',
  )
})

test('two keys joined by an underscore are both replaced', () => {
  const [one, other] = [`ghp_${body(36)}`, `AKIA${body(16).toUpperCase()}`]

  expect(redactTokenShapesSync(`${one}_${other}`)).toBe(
    '[REDACTED:github-token]_[REDACTED:aws-access-key-id]',
  )
})

test('a random name in front of a key is replaced with it', async () => {
  const text = `QWERTYUIOPASDFGHJKLZ_ghp_${body(36)} now`

  expect(redactSecretsSync(text)).toBe('[REDACTED:github-token] now')
  expect((await redactSecrets(text)).redacted).toBe('[REDACTED:github-token] now')
})

test('text dense with underscores and key beginnings scans in linear time', () => {
  const start = performance.now()

  for (const piece of [
    '_',
    'a_',
    '_npm_',
    '_eyJ',
    '_eyJa_',
    '_sk-',
    '_nus_',
    '_sb_secret_',
    '_SG.',
  ])
    redactTokenShapesSync(piece.repeat(50_000))
  expect(performance.now() - start).toBeLessThan(3_000)
})
