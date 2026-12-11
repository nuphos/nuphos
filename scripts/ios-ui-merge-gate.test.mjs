import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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

test("it waits while an approval's run has no jobs yet, queued behind a cancelled run", () => {
  assert.equal(verdict([{ run: 2 }]).outcome, 'wait')
})

test('a head no approval ran on, only comments, stays out', () => {
  assert.equal(verdict([]).outcome, 'fail')
  assert.equal(
    verdict([scope(1, 'completed', 'skipped'), ui(1, 'completed', 'skipped')]).outcome,
    'fail',
  )
})

// A fork's approval run waits for a maintainer's approval and lists no jobs, so the gate kept
// approved fork pull requests that change nothing the suite covers out of the queue (#5994).
test('the gate lets in a pull request that changes none of the files the suite watches', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const read = ci.match(/paths=\$\(sed -nE "(.+)" \.github\/workflows\/ios-ui\.yml\)/u)?.[1]

  assert.ok(read, 'the gate no longer reads the paths from ios-ui.yml')
  const paths = execFileSync('sed', ['-nE', read, '.github/workflows/ios-ui.yml'], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  }).trim()
  const watched = (file) => new RegExp(paths, 'u').test(file)

  assert.ok(watched('apps/ios/UITests/BotHeaderUITests.swift'))
  assert.ok(watched('.github/workflows/ios-ui.yml'))
  assert.ok(!watched('apps/cli/src/login.rs'))
  assert.match(
    ci,
    /if ! grep -qE "\$paths" <<< "\$files"; then\n {12}echo "No iOS UI change in #\$pr\."; exit 0/u,
  )
})
