import assert from 'node:assert/strict'
import test from 'node:test'

import { runnerCardBody, runnerOutput } from './homeRunnerState.ts'

const scalar = { kind: 'scalar', title: 'Open items', value: 3, unit: 'count' }
const read = (data: Record<string, unknown>, running = false) =>
  runnerCardBody({
    status: 'ok',
    boardTitle: 'Ops',
    runner: { id: 'r', running },
    number: 1,
    item: { id: 'r', version: 1, data },
  })

test('a runner card draws the output its item holds, also after a failed run', () => {
  assert.deepEqual(read({ output: scalar }), { kind: 'output', output: scalar })
  assert.deepEqual(read({ output: scalar, error: { message: 'x' } }), {
    kind: 'output',
    output: scalar,
  })
})

test('JSON a panel cannot draw is not handed to it', () => {
  assert.equal(runnerOutput({ output: { kind: 'table', title: 't' } }), null)
  assert.equal(runnerOutput({ output: { rows: [] } }), null)
  assert.equal(runnerOutput({ output: 'done' }), null)
  assert.equal(runnerOutput(undefined), null)
})

test('a malformed table, chart or number is refused, not handed to a renderer', () => {
  const table = { kind: 'table', title: 't', columns: [{ key: 'a' }], rows: [{ a: 1 }] }
  const chart = { kind: 'chart', title: 't', series: [{ key: 'a' }], data: [{ a: 1 }] }

  assert.ok(runnerOutput({ output: table }))
  assert.ok(runnerOutput({ output: chart }))
  for (const output of [
    { ...table, rows: [null] },
    { ...table, rows: [{ a: { toString: 1 } }] },
    { ...table, columns: [null] },
    { ...table, columns: [{ key: 'a', label: {} }] },
    { ...chart, series: [null] },
    { ...chart, data: [null] },
    { ...scalar, deltaPct: '4' },
    { ...scalar, sublabel: {} },
  ])
    assert.equal(runnerOutput({ output }), null, JSON.stringify(output))
})

test('a runner card says why it has nothing to draw', () => {
  assert.deepEqual(read({}), { kind: 'empty', reason: 'never_run' })
  assert.deepEqual(read({}, true), { kind: 'empty', reason: 'running' })
  assert.deepEqual(read({ ranAt: 'then', error: {} }), { kind: 'empty', reason: 'failed' })
  assert.deepEqual(read({ ranAt: 'then' }), { kind: 'empty', reason: 'no_output' })
})

test('a runner pin is gone with its runner or its Board', () => {
  assert.deepEqual(runnerCardBody({ status: 'not_found' }), { kind: 'gone' })
  assert.deepEqual(
    runnerCardBody({ status: 'ok', boardTitle: 'Ops', runner: null, number: 0, item: null }),
    {
      kind: 'gone',
    },
  )
  assert.deepEqual(runnerCardBody({ status: 'error' }), { kind: 'unreachable' })
})
