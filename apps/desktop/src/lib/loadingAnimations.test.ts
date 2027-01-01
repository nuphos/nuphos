import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

// These two run for as long as an agent turn does, so they must not draw every display frame.
test('the turn shimmer and spinner animate in steps', () => {
  assert.match(read('../index.css'), /animation: codex-shimmer 1\.45s steps\(44\) infinite;/)
  assert.match(read('../../tailwind.config.js'), /spin: 'spin 1s steps\(30\) infinite'/)
})
