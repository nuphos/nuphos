import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { errorMessage } from './constants'

const wrapped = (message: string) =>
  new Error(`Error invoking remote method 'atlas:call': Error: ${message}`)

test('a failure without a backend code reads without Electron’s wrapper', () => {
  assert.equal(errorMessage(wrapped('HTTP 502')), 'HTTP 502')
})

test('a backend refusal reads as its message', () => {
  const encoded = `__ATLAS_API_ERROR__${JSON.stringify({ message: 'Invalid token', code: 'bad_request' })}`

  assert.equal(errorMessage(wrapped(encoded)), 'Invalid token')
})
