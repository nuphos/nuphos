import assert from 'node:assert/strict'
import test from 'node:test'

import { emptyNavigation } from '../lib/appRoutes.ts'

import { restorePersistedTab } from './workspacePersistence.ts'

import type { NavigationSnapshot } from '../lib/appRoutes.ts'

const TEAM_ID = '64b5f1c2e4b0a1d2c3e4f501'

function retiredDatabaseSnapshot(): NavigationSnapshot {
  return {
    ...emptyNavigation({ kind: 'team', teamId: TEAM_ID }, 'team.agent'),
    scope: {
      kind: 'database-connection',
      teamId: TEAM_ID,
      connectionId: '64b5f1c2e4b0a1d2c3e4f502',
    } as unknown as NavigationSnapshot['scope'],
    active: 'database.overview',
  }
}

test('restorePersistedTab drops a tab whose active snapshot uses a retired scope kind', () => {
  const restored = restorePersistedTab({
    navHistory: [retiredDatabaseSnapshot()],
    navHistoryIndex: 0,
    title: 'prod-mongo',
  })

  assert.equal(restored, null)
})

test('restorePersistedTab strips retired scope entries from navHistory and keeps valid active tabs', () => {
  const teamHome = emptyNavigation({ kind: 'team', teamId: TEAM_ID }, 'team.agent')
  const restored = restorePersistedTab({
    navHistory: [retiredDatabaseSnapshot(), teamHome],
    navHistoryIndex: 1,
    title: 'Task',
  })

  assert.ok(restored)
  assert.equal(restored.scope.kind, 'team')
  assert.equal(restored.navHistory.length, 1)
  assert.equal(restored.navHistoryIndex, 0)
})
