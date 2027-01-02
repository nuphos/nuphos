import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

// These two run for as long as an agent turn does, so they must not draw every display frame.
test('the turn shimmer animates in steps', () => {
  assert.match(
    read('../index.css'),
    /animation: codex-shimmer calc\(22s \/ 15\) steps\(22\) infinite;/,
  )
})

test('the turn spinner animates in steps', () => {
  assert.match(read('../../tailwind.config.js'), /spin: 'spin 1s steps\(15\) infinite'/)
})

test('the shimmer in a closed row does not run', () => {
  assert.match(
    read('../index.css'),
    /\.t-collapse\[data-open='false'\] \.codex-shimmer-text \{\s*animation: none;/,
  )
})
