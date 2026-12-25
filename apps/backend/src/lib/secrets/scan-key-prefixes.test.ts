import { describe, expect, test } from 'bun:test'

import {
  findEmbeddedSecret,
  redactSecrets,
  redactSecretsSync,
  redactTokenShapes,
  redactTokenShapesSync,
} from './scan'

const SCANS = [
  redactSecretsSync,
  redactTokenShapesSync,
  redactTokenShapes,
  async (text: string) => (await redactSecrets(text)).redacted,
]
// Fictional values in the shape of each key.
const BODY = 'a1B2_c3-D4'.repeat(9)

describe.each([
  ['openai', 'sk-proj-', BODY],
  ['openai', 'sk-proj-', 'abcdEFGH'.repeat(6)],
  ['openai', 'sk-svcacct-', BODY],
  ['openai', 'sk-admin-', BODY],
  ['anthropic', 'sk-ant-api03-', BODY],
  ['anthropic', 'sk-ant-admin01-', BODY],
  ['anthropic', 'sk-ant-oat01-', BODY],
  ['anthropic', 'sk-ant-ort01-', BODY],
  ['openrouter', 'sk-or-v1-', '0123456789abcdef'.repeat(4)],
  // The first capital or digit comes late.
  ['openai', 'sk-proj-', `${'abc_def-'.repeat(3)}${BODY}`],
])('an %s key that begins with %s', (kind, prefix, body) => {
  test.each([' ', '\n', '\r\n', '\t', '=', '"', '%3D'])(
    'is redacted whole after %j',
    async (before) => {
      const text = (key: string) => JSON.stringify({ out: `the key${before}${key} was made` })

      for (const scan of SCANS)
        expect(await scan(text(prefix + body))).toBe(text(`[REDACTED:${kind}]`))
      expect(await findEmbeddedSecret(text(prefix + body))).toBe(
        'content appears to contain a secret API key',
      )
    },
  )
})

test('ordinary words that start the same way stay readable', async () => {
  for (const text of [
    '.sk-admin-sidebar-navigation-item-active { color: red }',
    '<div class="sk-proj-card sk-project-list-container-wide-2 sk-or-v1-toggle"></div>',
    'sk-circle sk-cube-grid sk-folding-cube sk-ant-design-table-row-expanded',
    'Paste your sk-ant-... or sk-proj-... key, such as sk-ant-api03-your-key-here',
    'sk-ant-oat01-fictional and sk-proj-abc123',
    'task-admin-Dashboard2-of-the-whole-company-page',
  ]) {
    expect(redactTokenShapesSync(text)).toBe(text)
    expect(await redactTokenShapes(text)).toBe(text)
    expect(await findEmbeddedSecret(text)).toBeNull()
  }
})

test('text dense with key beginnings scans in linear time', () => {
  const start = performance.now()

  for (const piece of ['sk-proj-', 'sk-admin-a', 'sk-ant-abc-', 'sk-or-v1-_', '-sk-ant-'])
    redactTokenShapesSync(piece.repeat(100_000))
  expect(performance.now() - start).toBeLessThan(1_500)
})
