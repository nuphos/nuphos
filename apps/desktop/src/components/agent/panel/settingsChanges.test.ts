import assert from 'node:assert/strict'
import { test } from 'node:test'

import { avatarFace, isSettingsChangePart, lineDiff, settingsChanges } from './settingsChanges.ts'

import type { ToolPart } from './parts.ts'

const part = (output: unknown, toolName = 'update_self', state = 'output-available'): ToolPart =>
  ({ type: 'tool', toolCallId: 'c', toolName, state, output }) as ToolPart

const changes = {
  name: { from: 'Old', to: 'New' },
  instructions: { from: 'Be brief.', to: 'Be kind.' },
}

test('the fields a call changed are read from an object, JSON text or MCP content', () => {
  const expected = [
    { field: 'name', from: 'Old', to: 'New' },
    { field: 'instructions', from: 'Be brief.', to: 'Be kind.' },
  ]

  assert.deepEqual(settingsChanges(part({ updated: ['title'], changes })), expected)
  assert.deepEqual(settingsChanges(part(JSON.stringify({ changes }))), expected)
  assert.deepEqual(
    settingsChanges(
      part([{ type: 'text', text: JSON.stringify({ changes }) }], 'mcp__nuphos-tools__update_self'),
    ),
    expected,
  )
})

test('a call that changed nothing, failed or is another tool shows no card', () => {
  assert.equal(isSettingsChangePart(part({ updated: ['title'], changes: {} })), false)
  assert.equal(isSettingsChangePart(part({ error: 'No' })), false)
  assert.equal(isSettingsChangePart(part({ changes }, 'update_self', 'input-available')), false)
  assert.equal(isSettingsChangePart(part({ changes }, 'update_thread')), false)
  assert.equal(isSettingsChangePart(part({ changes })), true)
  // Older transcripts have no changes.
  assert.equal(isSettingsChangePart(part({ updated: ['title'] })), false)
})

test('lineDiff keeps shared lines and marks the rest', () => {
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc'), [
    { kind: 'same', text: 'a' },
    { kind: 'removed', text: 'b' },
    { kind: 'added', text: 'x' },
    { kind: 'same', text: 'c' },
  ])
  assert.deepEqual(lineDiff('', 'new'), [{ kind: 'added', text: 'new' }])
  assert.deepEqual(lineDiff('old', ''), [{ kind: 'removed', text: 'old' }])
})

test('lineDiff keeps the shared start and end of a long text, and reads CRLF as lines', () => {
  const long = Array.from({ length: 401 }, (_, i) => `line ${i}`)
  const edited = long.with(200, 'changed')
  const diff = lineDiff(long.join('\n'), edited.join('\n'))

  assert.equal(diff.filter((line) => line.kind === 'same').length, 400)
  assert.deepEqual(
    diff.filter((line) => line.kind !== 'same'),
    [
      { kind: 'removed', text: 'line 200' },
      { kind: 'added', text: 'changed' },
    ],
  )
  assert.deepEqual(lineDiff('a\r\nb', 'a\r\nc'), [
    { kind: 'same', text: 'a' },
    { kind: 'removed', text: 'b' },
    { kind: 'added', text: 'c' },
  ])
  // Past the limit with nothing shared, every line is replaced.
  const all = lineDiff(long.join('\n'), long.map((l) => `${l}!`).join('\n'))

  assert.equal(all.filter((line) => line.kind === 'removed').length, 401)
})

test('a stored face is a catalog character or a photo', () => {
  assert.deepEqual(avatarFace('05-rembrandt'), { file: '05-rembrandt.svg', label: 'Rembrandt' })
  assert.equal(avatarFace('https://example.com/p.png'), null)
  assert.equal(avatarFace('stored-file'), null)
  assert.equal(avatarFace(''), null)
})
