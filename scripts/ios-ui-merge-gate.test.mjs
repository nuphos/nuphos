import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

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

// Approved on top of a pull request that changes iOS files, it shows none itself; those files are
// in its commit once its base is main.
test('an approval that did not run the suite keeps an iOS UI change out', () => {
  assert.equal(
    verdict([scope(1, 'completed', 'success'), ui(1, 'completed', 'skipped')]).outcome,
    'fail',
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

const scripts = dirname(fileURLToPath(import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'ios-ui-gate-'))

after(() => rmSync(dir, { recursive: true, force: true }))

const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: dir,
    encoding: 'utf8',
  }).trim()

function commit(title, path) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), title)
  git('add', path)
  git('commit', '-q', '--no-gpg-sign', '-m', title)

  return git('rev-parse', 'HEAD')
}

// Pull request N has the head `head-N`, whose approval started run N; UI is `<run>=<conclusion>`
// of its suite. A run UI does not name lists no jobs, like a fork's that waits for a maintainer.
mkdirSync(join(dir, 'bin'))
writeFileSync(
  join(dir, 'bin/gh'),
  `#!/usr/bin/env bash
case "$*" in
  "pr view "*) echo "head-$3" ;;
  *"/workflows/ios-ui.yml/runs?head_sha="*"&event=pull_request_review&"*)
    run=\${2#*head_sha=head-}; echo "\${run%%&*}" ;;
  *"/actions/runs/"*"/jobs "*)
    run=\${2#*/actions/runs/}; run=\${run%/jobs}
    for ui in $UI; do
      [ "\${ui%=*}" = "$run" ] || continue
      echo "{\\"run\\":$run,\\"name\\":\\"Approved iOS change\\",\\"status\\":\\"completed\\",\\"conclusion\\":\\"success\\"}"
      echo "{\\"run\\":$run,\\"name\\":\\"iOS UI tests (simulator)\\",\\"status\\":\\"completed\\",\\"conclusion\\":\\"\${ui#*=}\\"}"
      exit
    done
    echo "{\\"run\\":$run}" ;;
  *) echo "unexpected: gh $*" >&2; exit 1 ;;
esac
`,
)
writeFileSync(join(dir, 'bin/sleep'), '#!/bin/sh\n')
for (const name of ['gh', 'sleep']) chmodSync(join(dir, 'bin', name), 0o755)

function gate(base, head, ui = '') {
  const env = { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, GH_REPO: 'o/r', UI: ui }

  return spawnSync('bash', [join(scripts, 'ios-ui-merge-gate.sh'), base, head], {
    cwd: dir,
    env,
    encoding: 'utf8',
  })
}

git('init', '-q')
const main = commit('start (#1)', 'a.md')
const ios = commit('fix(ios): quote (#7) (#10)', 'apps/ios/UITests/BotHeaderUITests.swift')
const cli = commit('fix(cli): login (#11)', 'apps/cli/src/login.rs')
const ios2 = commit('fix(ios): list (#12)', 'apps/ios/nuphos-ios/Views/Chat/A.swift')

// The queue merges the groups ahead of a green one, so a green CLI change must not carry in an
// iOS change whose suite failed.
test('a group fails for a pull request ahead of its last one that did not pass', () => {
  const { status, stdout } = gate(main, cli, '10=failure')

  assert.equal(status, 1)
  assert.match(stdout, /::error::#10 did not pass the iOS UI tests/u)
  assert.equal(gate(main, ios2, '10=failure 12=success').status, 1)
  assert.equal(gate(main, ios2, '10=success 12=failure').status, 1)
  assert.equal(gate(main, ios2, '10=success 12=success').status, 0)
})

// A fork's approval run waits for a maintainer's approval and lists no jobs, so the gate kept
// approved fork pull requests that change nothing the suite covers out of the queue (#5994).
test('the gate lets in a pull request that changes none of the files the suite watches', () => {
  assert.equal(gate(ios, cli).status, 0)
  assert.equal(gate(cli, ios2).status, 1)
})

test('it fails rather than passes when it cannot tell', () => {
  assert.equal(gate(main, main).status, 1)
  assert.notEqual(gate('missing', cli, '10=success').status, 0)
  assert.equal(gate(ios2, commit('no number', 'b.md')).status, 1)
})

test('a suite job named for its matrix part counts as the suite', () => {
  const part = { ...ui(1, 'completed', 'success'), name: 'iOS UI tests (simulator) (1)' }

  assert.equal(verdict([scope(1, 'completed', 'success'), part]).outcome, 'pass')
})
