import assert from 'node:assert/strict'
import test from 'node:test'

import {
  emptyNavigation,
  navigationFromAppPath,
  pageLocationForNavigation,
} from '../lib/appRoutes.ts'

test('the team Boards list and detail routes round-trip', () => {
  const scope = { kind: 'team', teamId: 'team1' } as const

  for (const filter of ['', 'b1']) {
    const original = pageLocationForNavigation(emptyNavigation(scope, 'team.boards', { filter }))

    assert.ok(original)
    const parsed = navigationFromAppPath(original.href)

    assert.ok(parsed)
    assert.deepEqual(pageLocationForNavigation(parsed), original)
  }
})
