import assert from 'node:assert/strict'
import { test } from 'node:test'

import { localEnvironmentSessions } from './localEnvironmentSessions.ts'

const rows = [
  {
    sessionId: 'here',
    workspace: { path: '/Users/me/app', runtimeId: 'local_user_mac' },
  },
  {
    sessionId: 'codex',
    workspace: { path: '/Users/me/other', runtimeId: 'local_user_mac_codex' },
  },
  {
    sessionId: 'elsewhere',
    workspace: { path: '/Users/me/away', runtimeId: 'local_user_other' },
  },
  {
    sessionId: 'cloud',
    workspace: { path: '/workspace', runtimeId: 'pod-1' },
  },
  { sessionId: 'none' },
  {
    sessionId: 'relative',
    workspace: { path: 'app', runtimeId: 'local_user_mac' },
  },
]

test('only absolute folders bound to this computer are reported', () => {
  assert.deepEqual(localEnvironmentSessions(rows, 'user', 'mac'), [
    { sessionId: 'here', rootDir: '/Users/me/app' },
    { sessionId: 'codex', rootDir: '/Users/me/other' },
  ])
})
