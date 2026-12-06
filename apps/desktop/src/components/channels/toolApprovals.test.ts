import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pendingToolApprovals } from './toolApprovals.ts'

test('only tool approvals are listed, the oldest first, titled by their tool call', () => {
  assert.deepEqual(
    pendingToolApprovals({
      state: 'active',
      requests: [
        { waitId: 'w2', kind: 'agent-permission', ref: 'call-2', createdAt: 20 },
        { waitId: 'w0', kind: 'client-tool', ref: 'call-0', createdAt: 5 },
        { waitId: 'w1', kind: 'agent-permission', ref: 'call-1', createdAt: 10 },
        { waitId: 'w3', kind: 'agent-permission', createdAt: 1 },
      ],
      tools: [{ id: 'call-1', title: ' kubectl delete pod web ' }],
    }),
    [
      {
        waitId: 'w1',
        toolCallId: 'call-1',
        title: 'kubectl delete pod web',
        description: '',
        command: '',
        at: 10,
      },
      { waitId: 'w2', toolCallId: 'call-2', title: '', description: '', command: '', at: 20 },
    ],
  )
  assert.deepEqual(pendingToolApprovals(undefined), [])
})

test('a call says what it is for and the command it runs, unless the title already is the command', () => {
  const approvals = pendingToolApprovals({
    state: 'active',
    requests: [
      { waitId: 'w1', kind: 'agent-permission', ref: 'a', createdAt: 1 },
      { waitId: 'w2', kind: 'agent-permission', ref: 'b', createdAt: 2 },
    ],
    tools: [
      {
        id: 'a',
        title: 'Run command',
        description: ' Clear the build cache ',
        terminal: { terminalId: 't', command: ' rm -rf build ', status: 'running' },
      },
      { id: 'b', title: 'ls', terminal: { terminalId: 't', command: 'ls', status: 'running' } },
    ],
  })

  assert.deepEqual(
    approvals.map(({ description, command }) => [description, command]),
    [
      ['Clear the build cache', 'rm -rf build'],
      ['', ''],
    ],
  )
})
