import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { affectedShards, closure, shardRoots, standaloneEntries } from './affected.ts'

const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
const all = [...shardRoots().keys(), 'standalone']

test("the e2e job runs every shard in run.ts, and the standalone leg's suites", () => {
  const parts = /^ {8}part: \[(.+)\]$/mu
    .exec(ci)?.[1]
    .split(', ')
    .map((p) => p.replace(/'/gu, ''))
  assert.deepEqual(parts, all)
  for (const entry of standaloneEntries)
    assert.match(ci, new RegExp(`scripts/e2e/${entry}|e2e:${entry.slice(4, -3)}\\b`, 'u'), entry)
})

test('every shard has scenarios from files that exist', () => {
  for (const [shard, files] of shardRoots()) {
    assert.ok(files.length > 0, shard)
    assert.equal(closure(files).size >= files.length, true, shard)
  }
})

test('a change outside scripts/e2e runs every shard', () => {
  assert.deepEqual(affectedShards(['apps/desktop/src/App.tsx']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/step-up-scenarios.ts', 'bun.lock']), all)
})

test('run.ts, this script and a file no scenario loads run every shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/run.ts']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/affected.ts']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/no-such-file.ts']), all)
})

test('a scenario file runs only the shards that load it', () => {
  const shards = affectedShards(['scripts/e2e/step-up-scenarios.ts'])
  assert.ok(shards.includes('1b'))
  assert.ok(!shards.includes('2b'))
  assert.deepEqual(affectedShards(['scripts/e2e/run-host-cli.ts']), ['standalone'])
})

test('a helper every scenario loads runs every shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/ui.ts']), all)
})

test('unit tests alone run no shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/affected.test.ts']), [])
})
