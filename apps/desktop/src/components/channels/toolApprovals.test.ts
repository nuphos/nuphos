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
        input: undefined,
        at: 10,
      },
      {
        waitId: 'w2',
        toolCallId: 'call-2',
        title: '',
        description: '',
        input: undefined,
        at: 20,
      },
    ],
  )
  assert.deepEqual(pendingToolApprovals(undefined), [])
})

test('a call carries its title and the input it was given, and says what it is for', () => {
  const approvals = pendingToolApprovals({
    state: 'active',
    requests: [
      {
        waitId: 'w1',
        kind: 'agent-permission',
        ref: 'a',
        toolCall: { title: 'Bash', input: { command: 'rm -rf build', description: ' Clear it ' } },
        createdAt: 1,
      },
      { waitId: 'w2', kind: 'agent-permission', ref: 'b', createdAt: 2 },
    ],
    tools: [
      { id: 'a', title: 'Run command' },
      { id: 'b', title: 'ls', description: ' Lists files ' },
    ],
  })

  assert.deepEqual(
    approvals.map(({ title, description, input }) => [title, description, input]),
    [
      ['Bash', 'Clear it', { command: 'rm -rf build', description: ' Clear it ' }],
      ['ls', 'Lists files', undefined],
    ],
  )
})
