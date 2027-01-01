import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')

function job(name) {
  const start = ci.indexOf(`\n  ${name}:\n`)
  const end = ci.slice(start + 1).search(/\n {2}[a-z0-9_-]+:\n/u)

  return end === -1 ? ci.slice(start) : ci.slice(start, start + 1 + end)
}

const group = job('e2e').match(/^ {4}concurrency:\n {6}group: (.+)$/mu)?.[1] ?? ''

// Pull requests share a bounded number of e2e machines (#4152): six lanes for each part.
test('e2e pull request runs spread over six lanes per part, by run_id modulo 6', () => {
  assert.match(job('changes'), /^ {6}e2e_lane: \$\{\{ steps\.lane\.outputs\.lane \}\}$/mu)
  assert.match(job('changes'), /echo "lane=\$\(\(GITHUB_RUN_ID % 6 \+ 1\)\)" >> "\$GITHUB_OUTPUT"/u)
  assert.match(group, /needs\.changes\.outputs\.e2e_lane/u)
  assert.doesNotMatch(group, /endsWith\(github\.run_id/u)
  assert.match(group, /\}\}-\$\{\{ matrix\.part \}\}$/u)
})

// Nightly and release runs, with every shard, must not wait behind, or hold up, pull requests.
test('e2e in full mode has a group of its own', () => {
  assert.match(
    group,
    /\(inputs\.nightly \|\| inputs\.ref\) && format\('full-\{0\}', github\.run_id\)/u,
  )
})

// Nightly and the run before each release cover every shard. A push to a pull request does not run
// e2e; the merge queue checks that the approval's run passed instead (e2e-merge-gate.test.mjs).
test('of the events, only an approval runs the e2e a change reaches', () => {
  const condition = job('e2e').match(/^ {4}if: (.+)$/mu)?.[1] ?? ''

  assert.match(
    condition,
    /github\.event_name == 'pull_request_review' && needs\.changes\.outputs\.e2e == 'true'/u,
  )
  assert.doesNotMatch(condition, /'push'|'merge_group'|'pull_request'/u)
})

// main's run saves the ESLint caches, so a merge that lands right after must not cancel it.
test('a push to main does not cancel the run on main before it', () => {
  assert.match(
    ci,
    /^concurrency:\n(?: {2}.*\n)*? {2}cancel-in-progress: \$\{\{ github\.event_name != 'push' \}\}$/mu,
  )
})

// A macOS-only dispatch skips e2e; one that also asks for nightly keeps it.
test('a nightly dispatch runs e2e even when it also asks for macOS', () => {
  const condition = job('e2e').match(/^ {4}if: (.+)$/mu)?.[1] ?? ''

  assert.match(
    condition,
    /github\.event_name == 'workflow_dispatch' && \(inputs\.nightly \|\| !inputs\.macos\)/u,
  )
})

// An approved pull request that reaches e2e must run it and pass. The merge queue skips e2e and
// must pass the e2e and iOS UI gates, which only run there.
test('ok needs e2e and the merge queue gates wherever they run', () => {
  const ok = job('ok')
  const required = ok.match(/^ {10}REQUIRED: >-\n((?: {12}.+\n)+)/mu)?.[1].replace(/\s+/gu, ' ')
  const filter = ok.match(/bad="\$\(jq -r [\s\S]+?'\n([\s\S]+?)' <<< "\$NEEDS"\)"/u)?.[1]

  assert.ok(required && filter, 'the check in ok has moved')
  assert.match(
    ok,
    /^ {10}E2E: \$\{\{ github\.event_name == 'pull_request_review' && needs\.changes\.outputs\.e2e == 'true' \}\}$/mu,
  )

  const bad = (e2e, name, result) => {
    const args = { full: 'false', required, e2e: String(e2e) }

    return execFileSync(
      'jq',
      ['-r', ...Object.entries(args).flatMap((arg) => ['--argjson', ...arg]), filter],
      { encoding: 'utf8', input: JSON.stringify({ [name]: { result } }) },
    ).trim()
  }

  for (const name of ['e2e', 'e2e-gate', 'ios-ui-gate']) {
    for (const result of ['failure', 'cancelled']) {
      assert.equal(bad(false, name, result), `${name}: ${result}`)
    }
    for (const result of ['success', 'skipped']) assert.equal(bad(false, name, result), '')
  }

  assert.equal(bad(true, 'e2e', 'skipped'), 'e2e: skipped')
  assert.equal(bad(true, 'e2e', 'success'), '')
  assert.equal(bad(true, 'ios-ui-gate', 'skipped'), '')
})
