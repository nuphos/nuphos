import assert from 'node:assert/strict'
import { test } from 'node:test'

import { quarantine, unknownQuarantined } from './quarantine.ts'

test('each quarantined scenario names the issue that tracks its fix', () => {
  for (const [name, issue] of Object.entries(quarantine))
    assert.match(issue, /^https:\/\/github\.com\/nuphos\/nuphos\/issues\/\d+$/u, name)
})

test('an entry no shard runs is reported', () => {
  const list = { 'a scenario': 'https://github.com/nuphos/nuphos/issues/1', gone: '' }

  assert.deepEqual(unknownQuarantined(['a scenario', 'another'], list), ['gone'])
  assert.deepEqual(unknownQuarantined([], {}), [])
})
