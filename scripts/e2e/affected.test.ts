import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { affectedShards, chainNames, closure, standaloneEntries } from './affected.ts'

const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
const all = [...chainNames(), 'standalone']

test("the e2e job runs every chain, and the standalone leg's suites", () => {
  const parts = /^ {8}part: \[(.+)\]$/mu
    .exec(ci)?.[1]
    .split(', ')
    .map((p) => p.replace(/'/gu, ''))

  assert.deepEqual(parts?.toSorted(), all.toSorted())
  for (const entry of standaloneEntries)
    assert.match(ci, new RegExp(`scripts/e2e/${entry}|e2e:${entry.slice(4, -3)}\\b`, 'u'), entry)
})

test('every suite the e2e job runs on its own is a standalone entry', () => {
  const job = ci.slice(ci.indexOf('\n  e2e:\n'), ci.indexOf('\n  desktop-checks:\n'))
  const suites = [
    ...[...job.matchAll(/bun run e2e:([\w-]+)/gu)].map((m) => `run-${m[1]}.ts`),
    ...[...job.matchAll(/bun scripts\/e2e\/(run-[\w-]+\.ts)/gu)].map((m) => m[1]),
  ].filter((suite) => suite !== 'run-real-disk.ts') // dispatch only, never on a pull request

  assert.ok(suites.length > 0)
  for (const suite of suites) assert.ok(standaloneEntries.includes(suite), suite)
})

test('every chain loads chain.ts and scenarios from files that exist', () => {
  assert.ok(chainNames().length > 0)
  for (const name of chainNames()) {
    const reach = closure([`chains/${name}.ts`])

    assert.ok(reach.has('chain.ts'), name)
    assert.ok(reach.size > 2, name)
  }
})

test('a change outside scripts/e2e runs every shard', () => {
  assert.deepEqual(affectedShards(['apps/desktop/src/App.tsx']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/step-up-scenarios.ts', 'bun.lock']), all)
})

test('the config, this script and a file no scenario loads run every shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/playwright.config.ts']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/affected.ts']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/no-such-file.ts']), all)
})

test('chain.ts runs every chain and not the standalone leg', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/chain.ts']), chainNames())
})

test('a scenario file runs only the shards that load it', () => {
  const shards = affectedShards(['scripts/e2e/step-up-scenarios.ts'])

  assert.ok(shards.includes('1b'))
  assert.ok(!shards.includes('2b'))
  assert.deepEqual(affectedShards(['scripts/e2e/run-host-cli.ts']), ['standalone'])
})

// Chain 1 calls connectorSharingFlow inside a scenario it writes inline.
test('a scenario a shard writes inline runs that shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/connector-sharing-scenarios.ts']), ['1'])
})

test('the standalone leg does not reach the chains', () => {
  const reach = closure(standaloneEntries)

  assert.ok(!reach.has('chain.ts'))
  assert.ok([...reach].every((file) => !file.startsWith('chains/')))
  assert.ok(!reach.has('connector-sharing-scenarios.ts'))
})

test('a helper every scenario loads runs every shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/ui.ts']), all)
})

// stack.ts starts the agent fixture by path, so whatever the fixture loads reaches every shard.
test('a file the agent fixture loads runs every shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/acp-fixture.mjs']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/fixture-mcp.mjs']), all)
  assert.deepEqual(affectedShards(['scripts/e2e/fixture-commands.mjs']), all)
})

test('unit tests alone run no shard', () => {
  assert.deepEqual(affectedShards(['scripts/e2e/affected.test.ts']), [])
})
