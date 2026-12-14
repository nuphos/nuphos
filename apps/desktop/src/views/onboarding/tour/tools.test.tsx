import assert from 'node:assert/strict'

import { test } from 'bun:test'

// Run with bun, which resolves the module's extensionless imports.

import { connectableTools } from './tools'

test('a tour pick of only Gmail reaches the first chat with its Connect button', () => {
  assert.deepEqual(connectableTools(['gmail']), ['Gmail'])
})

test('every tool the first chat can connect survives the tour, in the tour’s order', () => {
  assert.deepEqual(connectableTools(['sentry', 'google-calendar', 'linear', 'google-drive']), [
    'Google Drive',
    'Google Calendar',
    'Linear',
    'Sentry',
  ])
  assert.deepEqual(connectableTools(['google-slides', 'google-docs', 'google-sheets']), [
    'Google Sheets',
    'Google Docs',
    'Google Slides',
  ])
  assert.deepEqual(connectableTools(['slack', 'gitlab']), [])
  assert.deepEqual(connectableTools([]), [])
})
