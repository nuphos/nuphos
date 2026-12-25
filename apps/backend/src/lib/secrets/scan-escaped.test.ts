import { describe, expect, test } from 'bun:test'

import {
  findEmbeddedSecret,
  redactSecrets,
  redactSecretsSync,
  redactTokenShapes,
  redactTokenShapesSync,
} from './scan'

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

  test('is left alone where it only continues a word', () => {
    expect(redactTokenShapesSync(`word${token}`)).toBe(`word${token}`)
  })
})

test('ordinary escaped text stays as it is', async () => {
  for (const text of [
    'https://example.com/?next=%2Fdocs%2Fstart%3Fpage%3D2%26q%3Dtask-list',
    JSON.stringify({ out: 'one\nup_next\tsk-button\nxox\r\nph\nup to 100%25 done' }),
    String.raw`C:\new\backup\task-runner\bin and \u001b[32mgreen\u001b[0m`,
    '100%25 of nup_ and ghp_ prefixes, 50%ab',
  ]) {
    expect(redactTokenShapesSync(text)).toBe(text)
    expect(await redactTokenShapes(text)).toBe(text)
  }
})

test('text dense with escapes and token beginnings scans in linear time', () => {
  const start = performance.now()

  for (const piece of [String.raw`\neyJ`, '%3DeyJ', '%253Dnup_', '%25', '\\', 'eyJ-'])
    redactTokenShapesSync(piece.repeat(200_000))
  expect(performance.now() - start).toBeLessThan(1_500)
})
