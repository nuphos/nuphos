import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatTraceError } from './notices.ts'

test('a failed trace query reads without Electron’s wrapper', () => {
  const failed = new Error("Error invoking remote method 'atlas:call': Error: HTTP 502")

  assert.equal(formatTraceError(failed, 'search').detail, 'HTTP 502')
})

test('a failed trace query keeps an error name such as TimeoutError', () => {
  const failed = new Error("Error invoking remote method 'atlas:call': TimeoutError: timed out")

  assert.equal(formatTraceError(failed, 'trace').detail, 'TimeoutError: timed out')
})
