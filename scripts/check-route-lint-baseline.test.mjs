import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { BASELINE, countDisables } from './check-route-lint-baseline.mjs'

const SCRIPT = path.join(import.meta.dirname, 'check-route-lint-baseline.mjs')
const RULE = 'nuphos/no-raw-route-registration'

/** A repository whose first commit holds `committed` as its baseline, or none when null. */
function repository(t, committed) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'route-lint-baseline-'))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(path.join(cwd, 'apps/backend/src'), { recursive: true })
  for (const name of ['a', 'b']) writeFileSync(path.join(cwd, `apps/backend/src/${name}.ts`), '')
  const write = (baseline) => writeFileSync(path.join(cwd, BASELINE), JSON.stringify(baseline))

  if (committed) write(committed)
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base', '--no-verify')
  const base = git('rev-parse', 'HEAD')
  const check = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    })

  return { base, check, write }
}

test('an unchanged or shorter list passes', (t) => {
  const { base, check, write } = repository(t, { [RULE]: ['src/a.ts', 'src/b.ts'] })

  assert.equal(check(base).status, 0)
  write({ [RULE]: ['src/b.ts'] })
  assert.equal(check(base).status, 0)
})

test('an added file fails and is named', (t) => {
  const { base, check, write } = repository(t, { [RULE]: ['src/a.ts'] })

  write({ [RULE]: ['src/a.ts', 'src/b.ts'] })
  const result = check(base)

  assert.equal(result.status, 1)
  assert.match(result.stderr, /src\/b\.ts was added/u)
  assert.doesNotMatch(result.stderr, /src\/a\.ts/u)
})

test('swapping one file for another still counts as an addition', (t) => {
  const { base, check, write } = repository(t, { [RULE]: ['src/a.ts'] })

  write({ [RULE]: ['src/b.ts'] })
  assert.equal(check(base).status, 1)
})

test('a file listed for one rule may not be added to another', (t) => {
  const other = 'nuphos/no-unscoped-data-access'
  const { base, check, write } = repository(t, { [RULE]: ['src/a.ts'], [other]: [] })

  write({ [RULE]: ['src/a.ts'], [other]: ['src/a.ts'] })
  assert.equal(check(base).status, 1)
})

test('a base without the list accepts the first one', (t) => {
  const { base, check, write } = repository(t, null)

  write({ [RULE]: ['src/a.ts'] })
  assert.equal(check(base).status, 0)
})

test('an entry for a deleted file fails, with or without a base', (t) => {
  const { base, check } = repository(t, { [RULE]: ['src/gone.ts'] })

  for (const args of [[], [base]]) {
    const result = check(...args)

    assert.equal(result.status, 1)
    assert.match(result.stderr, /src\/gone\.ts no longer exists/u)
  }
})

test('a base git cannot find fails instead of passing', (t) => {
  const { check } = repository(t, { [RULE]: ['src/a.ts'] })

  assert.notEqual(check('0'.repeat(40)).status, 0)
})

test('only disable comments that name the rule are counted', () => {
  const text = [
    `// eslint-disable-next-line ${RULE} -- served by the probe`,
    `/* eslint-disable no-console, ${RULE} */`,
    `// eslint-disable-next-line ${RULE}-extra`,
    '// eslint-disable-next-line no-console',
    `// ${RULE} is described here`,
  ].join('\n')

  assert.equal(countDisables(text, RULE), 2)
})
