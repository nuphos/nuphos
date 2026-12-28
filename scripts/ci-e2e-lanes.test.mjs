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

// Pull requests share a bounded number of e2e machines (#4152): three lanes for each part.
test('e2e pull request runs spread over three lanes per part, by run_id modulo 3', () => {
  assert.match(job('changes'), /^ {6}e2e_lane: \$\{\{ steps\.lane\.outputs\.lane \}\}$/mu)
  assert.match(job('changes'), /echo "lane=\$\(\(GITHUB_RUN_ID % 3 \+ 1\)\)" >> "\$GITHUB_OUTPUT"/u)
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

// Nightly and the run before each release cover every shard; main does not run e2e again.
test('a push to main does not run e2e', () => {
  const condition = job('e2e').match(/^ {4}if: (.+)$/mu)?.[1] ?? ''

  assert.match(
    condition,
    /\(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) && needs\.changes\.outputs\.e2e == 'true'/u,
  )
  assert.doesNotMatch(condition, /'push'/u)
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

// The merge queue runs the shards a group reaches in groups of its own, not in a pull request lane.
test('e2e in the merge queue has a group of its own', () => {
  assert.match(
    group,
    /github\.event_name == 'merge_group' && format\('queue-\{0\}', github\.run_id\)/u,
  )
})

// On a pull request e2e only advises; a merge group must pass the shards it reaches (#5695).
test('ok needs e2e in a merge group but not on a pull request', () => {
  const ok = job('ok')
  const value = (name) =>
    ok.match(new RegExp(`^ {10}${name}: >-\\n((?: {12}.+\\n)+)`, 'mu'))?.[1] ??
    ok.match(new RegExp(`^ {10}${name}: '(.+)'$`, 'mu'))?.[1]
  const script = ok.match(/bad="\$\(jq -r ([\s\S]+?) <<< "\$NEEDS"\)"/u)?.[1]

  assert.ok(script, 'the jq in ok has moved')
  assert.match(
    ok,
    /^ {10}QUEUE: \$\{\{ github\.event_name == 'merge_group' && 'true' \|\| 'false' \}\}$/mu,
  )
  assert.deepEqual(JSON.parse(value('QUEUE_REQUIRED')), ['e2e', 'ios-ui-gate'])
  assert.ok(!JSON.parse(value('REQUIRED')).includes('e2e'))
  assert.ok(!JSON.parse(value('REQUIRED')).includes('ios-ui-gate'))

  const filter = script.match(/'\n([\s\S]+)'$/u)[1]
  const bad = (queue, e2e) => {
    const args = {
      full: 'false',
      required: value('REQUIRED').replace(/\s+/gu, ' '),
      queue: String(queue),
      queued: value('QUEUE_REQUIRED'),
    }
    const needs = {
      format: { result: 'success' },
      e2e: { result: e2e },
      'ios-ui-gate': { result: 'success' },
    }

    return execFileSync(
      'jq',
      ['-r', ...Object.entries(args).flatMap((arg) => ['--argjson', ...arg]), filter],
      { encoding: 'utf8', input: JSON.stringify(needs) },
    ).trim()
  }

  for (const result of ['failure', 'cancelled']) {
    assert.equal(bad(false, result), '', `a pull request fails ok on e2e ${result}`)
    assert.equal(bad(true, result), `e2e: ${result}`)
  }
  for (const result of ['success', 'skipped']) assert.equal(bad(true, result), '')
})
