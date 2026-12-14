import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setStorageAccount } from '../../app/accountStorage.ts'

import {
  setSidebarMode,
  sidebarMode,
  startSidebarAccount,
  subscribeSidebarMode,
} from './sidebarModeStore.ts'

test('sidebar and main pane share one mode even when neither has a conversation', () => {
  const team = 'empty-mode-test'
  let notifications = 0
  const off = subscribeSidebarMode(() => {
    notifications += 1
  })

  assert.equal(sidebarMode(team, 0), 0)
  setSidebarMode(team, 1)
  assert.equal(sidebarMode(team, 0), 1)
  setSidebarMode(team, 0)
  assert.equal(
    sidebarMode(team, 1),
    0,
    'a stale session fallback cannot override explicit Bots mode',
  )
  assert.equal(sidebarMode('another-empty-team', 1), 1)
  assert.equal(notifications, 2)
  off()
  setSidebarMode(team, 1)
  assert.equal(notifications, 2)
})

function storage() {
  const values = new Map<string, string>()

  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
}

const enter = (account: string | null) => {
  setStorageAccount(account)
  startSidebarAccount(account)
}

test('account changes open Bots once, even for a restored Task in a shared team', (t) => {
  const globals = { window: globalThis, localStorage: storage(), sessionStorage: storage() }

  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)

    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    })
  }

  enter(null)
  enter('a')
  assert.equal(sidebarMode('shared', 1), 0)
  setSidebarMode('shared', 1)
  enter('a')
  assert.equal(sidebarMode('shared', 0), 1, 'same-account reload keeps the selection')
  enter('b')
  assert.equal(sidebarMode('shared', 1), 0)
  setSidebarMode('shared', 2)
  assert.equal(sidebarMode('shared', 0), 2)
  enter('a')
  assert.equal(sidebarMode('shared', 1), 0, 'returning skips the previously saved Tasks tab')
  enter('b')
  setSidebarMode('shared', 1)
  assert.equal(sidebarMode('shared', 0), 1, 'explicit Task navigation wins')
  enter(null)
})
