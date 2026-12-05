import assert from 'node:assert/strict'
import test from 'node:test'

import { verdict } from './ios-ui-merge-gate.mjs'

const scope = (run, status, conclusion) => ({
  run,
  name: 'Approved iOS change',
  status,
  conclusion,
})
const ui = (run, status, conclusion) => ({
  run,
  name: 'iOS UI tests (simulator)',
  status,
  conclusion,
})

test('a suite still running keeps the pull request out, as #5748 should have been', () => {
  assert.equal(
    verdict([scope(1, 'completed', 'success'), ui(1, 'in_progress', null)]).outcome,
    'fail',
  )
  assert.equal(verdict([scope(1, 'completed', 'success'), ui(1, 'queued', null)]).outcome, 'fail')
})

test('a failed or cancelled suite keeps it out', () => {
  assert.equal(
    verdict([scope(1, 'completed', 'success'), ui(1, 'completed', 'failure')]).outcome,
    'fail',
  )
  assert.equal(
    verdict([scope(1, 'completed', 'success'), ui(1, 'completed', 'cancelled')]).outcome,
    'fail',
  )
})

test('a passed suite lets it in, even after a cancelled earlier approval run', () => {
  const jobs = [
    scope(1, 'completed', 'success'),
    ui(1, 'completed', 'cancelled'),
    scope(2, 'completed', 'success'),
    ui(2, 'completed', 'success'),
  ]

  assert.equal(verdict(jobs).outcome, 'pass')
})

test('an approval of a pull request without an iOS UI change lets it in', () => {
  assert.equal(
    verdict([scope(1, 'completed', 'success'), ui(1, 'completed', 'skipped')]).outcome,
    'pass',
  )
})

test('it waits while the approval has not decided whether the suite runs', () => {
  assert.equal(verdict([scope(1, 'in_progress', null)]).outcome, 'wait')
  assert.equal(verdict([scope(1, 'completed', 'success')]).outcome, 'wait')
})

test('a head no approval ran on, only comments, stays out', () => {
  assert.equal(verdict([]).outcome, 'fail')
  assert.equal(
    verdict([scope(1, 'completed', 'skipped'), ui(1, 'completed', 'skipped')]).outcome,
    'fail',
  )
})
