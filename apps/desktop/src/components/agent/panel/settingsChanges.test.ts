import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isSettingsChangePart, lineDiff, settingsChanges } from './settingsChanges.ts'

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
