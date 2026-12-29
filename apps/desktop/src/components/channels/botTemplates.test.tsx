import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'

mock.module('../../api', () => ({ api: {} }))

const { ipcErrorMessage } = await import('./botTemplates')

const wrapped = (message: string) =>
  new Error(`Error invoking remote method 'agent:applyBotImport': Error: ${message}`)

test('a plain IPC failure reads without Electron’s wrapper', () => {
  assert.equal(
    ipcErrorMessage(wrapped('The selected agent is not currently available'), 'fallback'),
    'The selected agent is not currently available',
  )
})

test('an error name inside the wrapper is dropped too', () => {
  const offline = new Error(
    "Error invoking remote method 'agent:applyBotImport': TypeError: fetch failed",
  )

  assert.equal(ipcErrorMessage(offline, 'fallback'), 'fetch failed')
})

test('a backend error encoded for the renderer reads as its message', () => {
  const encoded = `__ATLAS_API_ERROR__${JSON.stringify({ message: 'No skills', code: 'apply_failed' })}`

  assert.equal(ipcErrorMessage(wrapped(encoded), 'fallback'), 'No skills')
  assert.equal(ipcErrorMessage(new Error(encoded), 'fallback'), 'No skills')
})

test('anything else falls back', () => {
  assert.equal(ipcErrorMessage('boom', 'fallback'), 'fallback')
  assert.equal(ipcErrorMessage(wrapped(''), 'fallback'), 'fallback')
})
