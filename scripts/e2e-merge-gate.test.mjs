import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'e2e-gate-'))
const repo = join(dir, 'repo')
const bin = join(dir, 'bin')

after(() => rmSync(dir, { recursive: true, force: true }))
mkdirSync(repo)
mkdirSync(bin)

const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim()

function commit(title, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  git('add', '-A')
  git('commit', '-q', '--no-gpg-sign', '-m', title)

  return git('rev-parse', 'HEAD')
}

// Each pull request's head is `head-<number>`; PASSED lists the heads with a passed e2e run, which
// only a request for successful approval runs of e2e.yml may see.
writeFileSync(
  join(bin, 'gh'),
  `#!/usr/bin/env bash
case "$*" in
  "pr view "*) echo "head-$3" ;;
  *"/workflows/e2e.yml/runs?head_sha="*"&event=pull_request_review&status=success "*)
    sha=\${2#*head_sha=}; [[ " $PASSED " == *" \${sha%%&*} "* ]] && echo 1 || echo 0 ;;
  *) echo "unexpected: gh $*" >&2; exit 1 ;;
esac
`,
)
chmodSync(join(bin, 'gh'), 0o755)

function gate(base, head, passed = '') {
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_REPO: 'o/r', PASSED: passed }
  const { status, stdout } = spawnSync('bash', [join(scripts, 'e2e-merge-gate.sh'), base, head], {
    cwd: repo,
    env,
    encoding: 'utf8',
  })

  return { status, stdout }
}

git('init', '-q')
const main = commit('start (#1)', { 'apps/desktop/package.json': '{"name":"d","version":"1"}' })
const desktop = commit('fix(desktop): quote (#7) (#10)', { 'apps/desktop/src/a.ts': 'a' })
const docs = commit('docs: a page (#11)', { 'apps/docs/a.md': 'a' })
const bump = commit('chore(release): desktop 2 (#12)', {
  'apps/desktop/package.json': '{"name":"d","version":"2"}',
})
const backend = commit('fix(backend): b (#13)', { 'apps/backend/src/b.ts': 'b' })

test('a pull request without a passed e2e run on its current head stays out', () => {
  const { status, stdout } = gate(main, desktop)

  assert.equal(status, 1)
  assert.match(stdout, /#10 has no passed e2e run on its head head-10/u)
  // A push after the approval: only the old head passed.
  assert.equal(gate(main, desktop, 'head-10-before-the-push').status, 1)
})

test('a passed e2e run on its current head lets it in', () => {
  assert.equal(gate(main, desktop, 'head-10').status, 0)
})

// The queue merges the groups ahead of a green one, so a green docs change must not carry them in.
test('a group fails for a pull request ahead of it that has not passed', () => {
  assert.equal(gate(main, docs).status, 1)
  assert.equal(gate(main, backend, 'head-13').status, 1)
  assert.equal(gate(main, backend, 'head-10').status, 1)
  assert.equal(gate(main, backend, 'head-10 head-13').status, 0)
})

test('changes e2e does not cover, and a release version bump, need no run', () => {
  assert.equal(gate(desktop, docs).status, 0)
  assert.equal(gate(docs, bump).status, 0)
})

test('it fails rather than passes when it cannot tell', () => {
  assert.equal(gate(main, main).status, 1)
  assert.notEqual(gate('missing', desktop, 'head-10').status, 0)
  const untitled = commit('no number', { 'apps/docs/b.md': 'b' })

  assert.equal(gate(backend, untitled).status, 1)
})

const read = (name) => readFileSync(join(scripts, '../.github/workflows', name), 'utf8')

test('only an approval against main runs e2e.yml, and a push to the pull request starts no run of it', () => {
  const e2e = read('e2e.yml')

  assert.match(e2e, /^on:\n {2}pull_request_review:\n {4}types: \[submitted\]\n\n/mu)
  assert.match(
    e2e,
    /^ {4}if: github\.event\.review\.state == 'approved' && github\.event\.pull_request\.base\.ref == 'main'$/mu,
  )
})

// On an approval every other output of `changes` must stay empty, or its job would run again.
test('an approval sets only the e2e outputs of changes', () => {
  const ci = read('ci.yml')
  const changes = ci.slice(ci.indexOf('\n  changes:\n'), ci.indexOf('\n  ios:\n'))
  const outputs = [...changes.matchAll(/^ {6}(\w+): \$\{\{ steps\.(\w+)\./gmu)]

  assert.ok(outputs.length > 10)
  for (const [, name, step] of outputs) {
    if (!name.startsWith('e2e')) assert.equal(step, 'filter', name)
  }
  for (const step of ['filter', 'bump']) {
    assert.match(
      changes,
      new RegExp(
        `(?:id: ${step}\\n {8}if: github\\.event_name != 'pull_request_review'\\n|if: github\\.event_name != 'pull_request_review'\\n {8}id: ${step}\\n)`,
        'u',
      ),
    )
  }
})
