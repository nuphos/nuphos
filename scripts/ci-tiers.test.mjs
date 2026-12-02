import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const ci = read('.github/workflows/ci.yml')
const jobsText = ci.slice(ci.indexOf('\njobs:\n'))
const jobs = [...jobsText.matchAll(/^ {2}([a-z0-9_-]+):$/gmu)].map((m) => m[1])

function job(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`)
  const end = text.slice(start + 1).search(/\n {2}[a-z0-9_-]+:\n/u)

  return end === -1 ? text.slice(start) : text.slice(start, start + 1 + end)
}

// The main ruleset requires only `ok`, so a job it does not wait for could fail unnoticed.
test('ok waits for every other job', () => {
  const needs = job(ci, 'ok')
    .match(/^ {4}needs:\n((?: {6}- .+\n)+)/mu)?.[1]
    .match(/- \S+/gu)
    .map((item) => item.slice(2))

  assert.deepEqual([...needs].sort(), jobs.filter((name) => name !== 'ok').sort())
  assert.match(job(ci, 'ok'), /^ {4}if: always\(\)$/mu)
  assert.match(job(ci, 'ok'), /^ {4}timeout-minutes: \d+$/mu)
})

// Nightly and every release run the whole suite, whatever the commit changed.
test('every job but the pull request checks runs in full mode', () => {
  for (const name of jobs.filter((name) => !['dco', 'changes', 'ok'].includes(name))) {
    const condition = job(ci, name).match(/^ {4}if: (.+(?:\n {6}.+)*)$/mu)?.[1] ?? ''

    assert.match(condition, /inputs\.ref/u, `${name} does not run when a release calls CI`)
  }
})

// A release calls CI with the commit it releases; every job must test that commit.
test('every checkout in CI pins the commit a release passes in', () => {
  const checkouts = ci
    .split(/\n(?= +- uses: )/u)
    .filter((step) => /uses: actions\/checkout@/u.test(step))

  assert.ok(checkouts.length > 0)
  for (const step of checkouts) assert.match(step, /\n +ref: \$\{\{ inputs\.ref \}\}\n/u)
})

const gates = {
  'release-backend': 'publish',
  'release-cli': 'validate',
  'release-desktop': 'build',
  'release-ios': 'testflight',
}

for (const [name, gated] of Object.entries(gates)) {
  test(`${name} runs the full CI suite before it builds or publishes`, () => {
    const release = read(`.github/workflows/${name}.yml`)
    const ciJob = job(release, 'ci')

    assert.match(ciJob, /^ {4}needs: provenance$/mu)
    assert.match(ciJob, /^ {4}uses: \.\/\.github\/workflows\/ci\.yml$/mu)
    assert.match(ciJob, /^ {6}ref: \$\{\{ needs\.provenance\.outputs\.sha \}\}$/mu)
    assert.match(job(release, gated), /^ {4}needs: \[[^\]]*\bci\b[^\]]*\]$/mu)
  })
}

const macJobs = ['ios', 'cli-macos', 'skill-install', 'desktop']

// The macOS jobs use the maintainers' Mac only when NUPHOS_M1 says it is up, and never for a
// release; GitHub's hosted Macs stay the fallback.
test('the macOS jobs fall back to hosted Macs and run on the weekday schedule', () => {
  assert.match(ci, /^ {2}schedule:\n {4}- cron: '0 2 \* \* 1-5'$/mu)
  for (const name of macJobs) {
    const text = job(ci, name)
    const runsOn = text.match(/^ {4}runs-on: (.+)$/mu)?.[1] ?? ''

    assert.match(runsOn, /vars\.NUPHOS_M1 == 'true' && !inputs\.ref/u, name)
    assert.match(runsOn, /'nuphos-m1' \|\| /u, `${name} has no hosted fallback`)
    assert.match(text, /github\.event_name == 'schedule'/u, `${name} does not run on the schedule`)
    assert.match(text, /^ {4}concurrency:\n {6}group: .+'macos-nightly'/mu, name)
  }
})

// DEVELOPER_DIR names an Xcode path that exists only on the runner ios picked, so both must
// make the same choice.
test('ios picks its Xcode path with the same condition as its runner', () => {
  const text = job(ci, 'ios')
  const runsOn = text.match(/^ {4}runs-on: \$\{\{ (.+) && 'nuphos-m1' \|\| /mu)?.[1]
  const developerDir = text.match(
    /^ {6}DEVELOPER_DIR: \$\{\{ (.+) && '\/Applications\/Xcode\.app/mu,
  )?.[1]

  assert.ok(runsOn)
  assert.equal(developerDir, runsOn)
})

// A release builds and tests from nothing: no cache another run wrote may reach what it ships.
const releaseWorkflows = [
  'android-release',
  'release-backend',
  'release-cli',
  'release-desktop',
  'release-ios',
  'release-provenance',
  'runtime-build',
  'runtime-release',
]
const steps = (text) => text.split(/\n(?= +- )/u)
const cacheStep =
  /uses: (?:Swatinem\/rust-cache|actions\/cache|\.\/\.github\/actions\/openab-binaries)\b/u

test('the release workflows restore and save no cache', () => {
  for (const name of releaseWorkflows) {
    const text = read(`.github/workflows/${name}.yml`)

    assert.doesNotMatch(text, cacheStep, name)
    assert.doesNotMatch(text, /^ +(?:cache|cache-from|cache-to): /mu, name)
    assert.doesNotMatch(text, /sccache|kache|RUSTC_WRAPPER/u, name)
    for (const step of steps(text).filter((step) => /uses: oven-sh\/setup-bun@/u.test(step))) {
      assert.match(step, /^ +no-cache: true$/mu, `${name} lets setup-bun cache Bun`)
    }
  }
})

test('CI uses no cache when a release calls it', () => {
  assert.match(ci, /^ {6}no_cache:\n(?: {8}.+\n)* {8}default: true$/mu)
  for (const name of Object.keys(gates)) {
    assert.match(job(read(`.github/workflows/${name}.yml`), 'ci'), /^ {6}no_cache: true$/mu, name)
  }
  assert.doesNotMatch(ci, /sccache|kache|RUSTC_WRAPPER/u)
  for (const step of steps(ci)) {
    if (cacheStep.test(step)) assert.match(step, /if: .*!inputs\.no_cache/u, step)
    if (/uses: oven-sh\/setup-bun@/u.test(step)) {
      assert.match(step, /^ +no-cache: \$\{\{ inputs\.no_cache == true \}\}$/mu, step)
    }
    for (const line of step.match(/^ +(?:cache|cache-from|cache-to): .+$/gmu) ?? []) {
      assert.match(line, /\$\{\{ !inputs\.no_cache && '.+' \|\| '' \}\}$/u, line)
    }
  }
})

// On a pull request e2e only advises; a merge group must pass the shards it reaches (#5695).
test('ok needs e2e in a merge group but not on a pull request', () => {
  const ok = job(ci, 'ok')
  const value = (name) =>
    ok.match(new RegExp(`^ {10}${name}: >-\\n((?: {12}.+\\n)+)`, 'mu'))?.[1] ??
    ok.match(new RegExp(`^ {10}${name}: '(.+)'$`, 'mu'))?.[1]
  const program = ok.match(/'\n((?: {12}.+\n)+?) {12}\| "\\\(\.key\): \\\(\.value\.result\)"' <<</u)
  const script = ok.match(/bad="\$\(jq -r ([\s\S]+?) <<< "\$NEEDS"\)"/u)?.[1]

  assert.ok(program && script, 'the jq in ok has moved')
  assert.match(
    ok,
    /^ {10}QUEUE: \$\{\{ github\.event_name == 'merge_group' && 'true' \|\| 'false' \}\}$/mu,
  )
  assert.deepEqual(JSON.parse(value('QUEUE_REQUIRED')), ['e2e'])
  assert.ok(!JSON.parse(value('REQUIRED')).includes('e2e'))

  const filter = script.match(/'\n([\s\S]+)'$/u)[1]
  const bad = (queue, e2e) => {
    const args = {
      full: 'false',
      required: value('REQUIRED').replace(/\s+/gu, ' '),
      queue: String(queue),
      queued: value('QUEUE_REQUIRED'),
    }
    const needs = { format: { result: 'success' }, e2e: { result: e2e } }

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

// The merge queue runs the shards a group reaches, in groups of its own, once more on a failure.
test('e2e runs in the merge queue and retries only there', () => {
  const e2e = job(ci, 'e2e')

  assert.match(
    e2e.match(/^ {4}if: (.+)$/mu)?.[1] ?? '',
    /\(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) && needs\.changes\.outputs\.e2e == 'true'/u,
  )
  assert.match(
    e2e,
    /github\.event_name == 'merge_group' && format\('queue-\{0\}', github\.run_id\)/u,
  )
  assert.match(e2e, /^ {6}E2E_RETRY: \$\{\{ github\.event_name == 'merge_group' \}\}$/mu)
  for (const run of e2e.matchAll(/^ {10}(?:xvfb-run .+|bun (?:run e2e|scripts\/e2e\/).*)$/gmu)) {
    assert.fail(`${run[0].trim()} does not go through retry-once.sh`)
  }
})
