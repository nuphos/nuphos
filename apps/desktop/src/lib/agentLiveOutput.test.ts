import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shellsFromRuntimeState } from '../components/agent/panel/shells.ts'
import { applyToolOutputDelta } from '../components/agent/panel/toolOutputDelta.ts'

import { getLiveOutput, publishLiveOutput } from './agentLiveOutput.ts'

import type { RuntimeExecution } from './runtimeExecution.ts'

const running = {
  tools: [{ id: 'exec-1', terminal: { terminalId: 'exec-1', command: 'tick', status: 'running' } }],
} as unknown as RuntimeExecution

test("a running command's background row shows what its stream printed", () => {
  const delta = { toolCallId: 'exec-1', stream: 'stdout' }
  let parts = applyToolOutputDelta([], { ...delta, delta: 'tick 1\n' })

  parts = applyToolOutputDelta(parts, { ...delta, delta: 'tick 2\n' })
  publishLiveOutput([{ parts }])
  assert.equal(shellsFromRuntimeState(running, getLiveOutput())[0]?.output, 'tick 1\ntick 2\n')
})
