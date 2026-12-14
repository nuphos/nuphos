import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'

import { setSidebarMode, sidebarMode } from '../components/sidebar/sidebarModeStore'

function storage() {
  const values = new Map<string, string>()

  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
}

Object.assign(globalThis, {
  window: globalThis,
  localStorage: storage(),
  sessionStorage: storage(),
})
let active = 'alex'

mock.module('../api', () => ({
  api: { authListAccounts: async () => [{ active: true, key: active }] },
}))
mock.module('../components/agent/panel/composerDrafts', () => ({ claimComposerDrafts: () => {} }))
mock.module('../lib/analytics', () => ({ identifyUser: () => {} }))

const { enterAs } = await import('./startupAuth')

async function signIn(id: string) {
  active = id
  await enterAs({ id, name: id, username: id, email: id + '@example.test' })
}

test('a second account in the same team lands on Bots even when the first left Tasks open', async () => {
  await signIn('alex')
  setSidebarMode('shared', 1)
  await signIn('sam')
  assert.equal(sidebarMode('shared', 0), 0, 'the second account should open Bots')
  setSidebarMode('shared', 2)
  await signIn('alex')
  assert.equal(sidebarMode('shared', 1), 0, 'switching back should open Bots')
})
