import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyLiveToolOutputDelta,
  clearLiveToolOutput,
  getLiveToolOutputs,
  pruneLiveToolOutputForState,
} from './liveToolOutput.ts'

import type { RuntimeExecution } from './runtimeExecution.ts'

test('appends, replaces, caps tail, and ignores omitted placeholders', () => {
  clearLiveToolOutput('s1')
  applyLiveToolOutputDelta('s1', {
    type: 'tool-output-delta',
    toolCallId: 'c1',
    stream: 'stdout',
    delta: 'tick 1\n',
  })
  applyLiveToolOutputDelta('s1', {
    type: 'tool-output-delta',
    toolCallId: 'c1',
    stream: 'stdout',
    delta: 'tick 2\n',
  })
  applyLiveToolOutputDelta('s1', {
    type: 'tool-output-delta',
    omitted: true,
  })
  assert.equal(getLiveToolOutputs().get('s1')?.get('c1')?.stdout, 'tick 1\ntick 2\n')

  applyLiveToolOutputDelta('s1', {
    type: 'tool-output-delta',
    toolCallId: 'c1',
    stream: 'stdout',
    delta: 'snapshot\n',
    replace: true,
  })
  assert.equal(getLiveToolOutputs().get('s1')?.get('c1')?.stdout, 'snapshot\n')

  clearLiveToolOutput('s1', 'c1')
  assert.equal(getLiveToolOutputs().get('s1'), undefined)
})

test('prunes exited terminals and idle sessions with no running terminals', () => {
  clearLiveToolOutput('s2')
  applyLiveToolOutputDelta('s2', {
    type: 'tool-output-delta',
    toolCallId: 't1',
    stream: 'stdout',
    delta: 'running\n',
  })
  applyLiveToolOutputDelta('s2', {
    type: 'tool-output-delta',
    toolCallId: 't2',
    stream: 'stdout',
    delta: 'still running\n',
  })

  pruneLiveToolOutputForState('s2', {
    state: 'active',
    tools: [
      { id: 't1', terminal: { terminalId: 't1', status: 'exited' } },
      { id: 't2', terminal: { terminalId: 't2', status: 'running' } },
    ],
  } as RuntimeExecution)
  assert.equal(getLiveToolOutputs().get('s2')?.has('t1'), false)
  assert.equal(getLiveToolOutputs().get('s2')?.get('t2')?.stdout, 'still running\n')

  pruneLiveToolOutputForState('s2', {
    state: 'idle',
    tools: [],
  } as RuntimeExecution)
  assert.equal(getLiveToolOutputs().get('s2'), undefined)
})
