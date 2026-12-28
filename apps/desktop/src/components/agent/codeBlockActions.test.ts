import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')
  .split('/*')
  .map((part, i) => (i ? part.slice(part.indexOf('*/') + 2) : part))
  .join('')

test('the code block copy button stays inside the header', () => {
  // Streamdown absolutely positions this wrapper at the block's top edge, so a
  // negative margin (written for an in-flow wrapper) pushes the icon out of the card.
  const rule = css
    .split('}')
    .find((chunk) => chunk.includes("> div:has(> [data-streamdown='code-block-actions'])"))

  assert.ok(rule, 'the actions wrapper rule exists')
  assert.doesNotMatch(rule, /-m[a-z]?-\d|margin-top:\s*-/)
  // The header starts below the block's 8px top padding (pt-2).
  assert.match(rule, /top-2/)
})
