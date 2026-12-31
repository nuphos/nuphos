import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const script = new URL('./android-auto-release.sh', import.meta.url).pathname
const provenance = new URL('./verify-release-provenance.sh', import.meta.url).pathname

// A stand-in for gh that answers from env and logs every mutating call.
const fakeGh = `#!/usr/bin/env bash
case "$*" in
  *"git/ref/tags/"*)
    if [[ -n "$FAKE_TAG_EXISTS" ]]; then exit 0; fi
    echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
  *"/commits/"*) echo web-flow ;;
  *"event=merge_group"*)
    sha="\${2#*head_sha=}"; sha="\${sha%%&*}"
    passed="$FAKE_QUEUED"
    # A query that names no workflow also counts the runs of other workflows.
    [[ "$*" == *"actions/workflows/ci.yml/runs?"* ]] || passed="$passed $FAKE_OTHER_RUNS"
    case " $passed " in *" $sha "*) echo 1 ;; *) echo 0 ;; esac ;;
  *"git/refs"*)
    echo "$*" >> "$FAKE_LOG"
    if [[ -n "$FAKE_REF_ERROR" ]]; then echo "$FAKE_REF_ERROR" >&2; exit 1; fi ;;
  "workflow run"*)
    echo "$*" >> "$FAKE_LOG"
    if [[ -n "$FAKE_DISPATCH_FAIL" ]]; then exit 1; fi ;;
  *) echo "unexpected gh call: $*" >&2; exit 99 ;;
esac
`

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })

  assert.equal(r.status, 0, r.stderr)

  return r.stdout.trim()
}

// Builds a repo whose main holds a base commit (android 1.0.0) and one commit per entry.
function repo(commits) {
  const dir = mkdtempSync(join(tmpdir(), 'android-auto-'))
  const bin = mkdtempSync(join(tmpdir(), 'android-auto-bin-'))

  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 't@example.com')
  git(dir, 'config', 'user.name', 't')
  git(dir, 'config', 'commit.gpgsign', 'false')
  mkdirSync(join(dir, 'apps/android'), { recursive: true })
  mkdirSync(join(dir, 'scripts'))
  copyFileSync(provenance, join(dir, 'scripts/verify-release-provenance.sh'))
  writeFileSync(join(bin, 'gh'), fakeGh)
  chmodSync(join(bin, 'gh'), 0o755)

  const shas = []
  const commit = (subject, version) => {
    if (version) writeFileSync(join(dir, 'apps/android/package.json'), JSON.stringify({ version }))
    else writeFileSync(join(dir, 'other.txt'), subject)
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', subject)
    shas.push(git(dir, 'rev-parse', 'HEAD'))
  }

  commit('base', '1.0.0')
  for (const [subject, version] of commits) commit(subject, version)
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')

  return { dir, bin, shas }
}

function run({ dir, bin, shas }, { head = shas.at(-1), queued = [], ...env } = {}) {
  const log = join(dir, '..', `${dir.split('/').at(-1)}.log`)

  writeFileSync(log, '')

  const r = spawnSync('bash', [script], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'nuphos/nuphos',
      GITHUB_SHA: head,
      FAKE_LOG: log,
      FAKE_QUEUED: queued.join(' '),
      ...env,
    },
  })

  return { status: r.status, out: r.stdout + r.stderr, calls: readFileSync(log, 'utf8').trim() }
}

const bump = ['chore(release): backend 0.1.0, android 1.1.0 (#1)', '1.1.0']

test('tags the release bump and dispatches the release workflow', () => {
  const r = repo([bump])
  const res = run(r, { queued: [r.shas[1]] })

  assert.equal(res.status, 0, res.out)
  assert.match(res.calls, new RegExp(`ref=refs/tags/android-v1\\.1\\.0 -f sha=${r.shas[1]}`, 'u'))
  assert.match(
    res.calls,
    /workflow run android-release\.yml -R nuphos\/nuphos --ref main -f tag=android-v1\.1\.0/u,
  )
})

test('does nothing when the tag already exists', () => {
  const r = repo([bump])
  const res = run(r, { queued: [r.shas[1]], FAKE_TAG_EXISTS: '1' })

  assert.equal(res.status, 0, res.out)
  assert.equal(res.calls, '')
  assert.match(res.out, /already exists/u)
})

test('tags the first later commit that passed the merge queue when the bump did not', () => {
  const r = repo([bump, ['feat: x (#2)'], ['fix: y (#3)']])
  const res = run(r, { queued: [r.shas[2], r.shas[3]] })

  assert.equal(res.status, 0, res.out)
  assert.match(res.calls, new RegExp(`sha=${r.shas[2]}`, 'u'))
  assert.doesNotMatch(res.calls, new RegExp(r.shas[3], 'u'))
})

test('waits for a later push when nothing has passed the merge queue yet', () => {
  const r = repo([bump, ['feat: x (#2)']])
  const res = run(r, { queued: [] })

  assert.equal(res.status, 0, res.out)
  assert.equal(res.calls, '')
  assert.match(res.out, /retries/u)
})

test('counts only CI workflow runs as passing the merge queue', () => {
  const r = repo([bump])
  const res = run(r, { FAKE_OTHER_RUNS: r.shas[1] })

  assert.equal(res.status, 0, res.out)
  assert.equal(res.calls, '')
  assert.match(res.out, /retries/u)

  const gate = spawnSync('bash', [provenance, r.shas[1]], {
    cwd: r.dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${r.bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'nuphos/nuphos',
      FAKE_QUEUED: '',
      FAKE_OTHER_RUNS: r.shas[1],
    },
  })

  assert.equal(gate.status, 1, gate.stdout + gate.stderr)
  assert.match(gate.stdout, /did not pass the merge queue/u)
})

test('fails when the release title and the file disagree', () => {
  const r = repo([['chore(release): android 1.2.0 (#1)', '1.1.0']])
  const res = run(r, { queued: [r.shas[1]] })

  assert.equal(res.status, 1)
  assert.equal(res.calls, '')
  assert.match(res.out, /says android 1\.2\.0 but .* says 1\.1\.0/u)
})

test('ignores a version change that is not a release commit', () => {
  const r = repo([['feat(android): bump by hand (#1)', '1.1.0']])
  const res = run(r, { queued: [r.shas[1]] })

  assert.equal(res.status, 0, res.out)
  assert.equal(res.calls, '')
  assert.match(res.out, /not releasing/u)
})

test('rejects a version the release workflow would reject', () => {
  const r = repo([['chore(release): android 1.100.0 (#1)', '1.100.0']])
  const res = run(r, { queued: [r.shas[1]] })

  assert.equal(res.status, 1)
  assert.match(res.out, /below 100/u)
})

test('a dry run reports and changes nothing', () => {
  const r = repo([bump])
  const res = run(r, { queued: [r.shas[1]], DRY_RUN: 'true' })

  assert.equal(res.status, 0, res.out)
  assert.equal(res.calls, '')
  assert.match(res.out, /Dry run: would create android-v1\.1\.0/u)
})

test('leaves the dispatch to the run that won the tag race', () => {
  const r = repo([bump])
  const res = run(r, { queued: [r.shas[1]], FAKE_REF_ERROR: 'Reference already exists' })

  assert.equal(res.status, 0, res.out)
  assert.doesNotMatch(res.calls, /workflow run/u)
})

test('fails loudly and says how to recover when the dispatch fails', () => {
  const r = repo([bump])
  const res = run(r, { queued: [r.shas[1]], FAKE_DISPATCH_FAIL: '1' })

  assert.equal(res.status, 1)
  assert.match(res.out, /dispatch it by hand/u)
})
