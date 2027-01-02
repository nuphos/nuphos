import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import { emptyNavigation } from '../../../lib/app-routes/parseShared.ts'
import { serializeWorkspace } from '../../workspacePersistence.ts'
import { createWorkspaceTab, createWorkspaceTabFromNavigation } from '../../workspaceTabFactory.ts'
import { MAIN_PAGE_BUCKET_KEY } from './workspaceState.ts'
import {
  LEGACY_WORKSPACE_TABS_STORAGE_KEY,
  NO_SESSION_TAB_BUCKET_KEY,
  WORKSPACE_TABS_STORAGE_KEY,
} from '../../workspaceTabState.ts'

import { createWorkspaceStore } from './workspaceStore.ts'
import {
  hydrateWorkspaceState,
  persistWorkspaceStore,
  serializeWorkspaceBuckets,
} from './workspaceStorePersistence.ts'

import type { PersistedWorkspaceBySession } from '../../workspacePersistence'

const TEAM = 'cccccccccccccccccccccccc'
const storage = new Map<string, string>()

Object.assign(globalThis, {
  window: globalThis,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
})

beforeEach(() => storage.clear())

function persistedStrip(count: number, activeIndex: number) {
  const tabs = Array.from({ length: count }, () => ({
    ...createWorkspaceTab(TEAM),
    active: 'team.monitoring',
  }))
  const persisted = serializeWorkspace(tabs, tabs[activeIndex].id)

  assert.ok(persisted)

  return persisted
}

test('hydrates each session’s strip with its active tab and a closed dock', () => {
  const state = hydrateWorkspaceState({ 'session-a': persistedStrip(3, 1) })
  const bucket = state.buckets['session-a']

  assert.equal(bucket.tabs.length, 3)
  assert.equal(bucket.activeTabId, bucket.tabs[1].id)
  assert.equal(bucket.dockOpen, false)
})

test('adopts the pre-per-session strip as the no-session bucket', () => {
  storage.set(LEGACY_WORKSPACE_TABS_STORAGE_KEY, JSON.stringify(persistedStrip(2, 0)))

  const state = hydrateWorkspaceState()

  assert.deepEqual(Object.keys(state.buckets), [NO_SESSION_TAB_BUCKET_KEY])
  assert.equal(state.buckets[NO_SESSION_TAB_BUCKET_KEY].tabs.length, 2)
})

test('upgrades a restored legacy Connectors launcher tab to a New Tab', () => {
  const launcher = { ...createWorkspaceTab(TEAM), active: 'team.integrations' }
  const persisted = serializeWorkspace(
    [{ ...launcher, navHistory: [{ ...launcher.navHistory[0], active: 'team.integrations' }] }],
    launcher.id,
  )

  assert.ok(persisted)
  const state = hydrateWorkspaceState({ s: persisted })

  assert.equal(state.buckets.s.tabs[0].active, 'team.new-tab')
})

test('restores a tab saved on Connectors on the agent home, its history included', () => {
  const tab = createWorkspaceTab(TEAM)
  const connectors = emptyNavigation({ kind: 'team', teamId: TEAM }, 'team.integrations', {
    connectorDetail: { provider: 'aws', connectorId: 'c-1', name: 'AWS' },
  })
  const state = hydrateWorkspaceState({
    s: {
      tabs: [
        {
          navHistory: [{ ...tab.navHistory[0], active: 'team.architecture' }, connectors],
          navHistoryIndex: 1,
        },
        { navHistory: [{ ...tab.navHistory[0], active: 'team.accounts' }], navHistoryIndex: 0 },
      ],
      activeIndex: 0,
    },
  })
  const [detail, legacy] = state.buckets.s.tabs

  assert.equal(detail.active, 'team.agent')
  assert.equal(detail.connectorDetail, null)
  assert.deepEqual(
    detail.navHistory.map((page) => page.active),
    ['team.architecture', 'team.agent'],
  )
  assert.equal(legacy.active, 'team.agent')
})

test('restores a tab saved on a retired dashboard as the Board with the same id', () => {
  const tab = createWorkspaceTab(TEAM)
  const snapshot = tab.navHistory[0]
  const ref = { dashboardId: 'dash-1', dashboardName: 'AWS spend' }
  const saved = [
    { ...snapshot, active: 'team.cost-management', costDashboard: ref },
    { ...snapshot, active: 'team.dashboards', nuphosDashboard: ref },
    // Stats could hold a dashboard open on itself.
    { ...snapshot, active: 'team.home', nuphosDashboard: ref },
    { ...snapshot, active: 'team.dashboards', filter: 'x', nuphosDashboard: null },
  ]
  const state = hydrateWorkspaceState({
    [MAIN_PAGE_BUCKET_KEY]: {
      tabs: saved.map((entry) => ({
        navHistory: [entry],
        navHistoryIndex: 0,
        title: 'Cost Management',
      })) as PersistedWorkspaceBySession[string]['tabs'],
      activeIndex: 0,
    },
  })

  assert.deepEqual(
    state.buckets[MAIN_PAGE_BUCKET_KEY].tabs.map((restored) => [restored.active, restored.filter]),
    [
      ['team.boards', 'dash-1'],
      ['team.boards', 'dash-1'],
      ['team.boards', 'dash-1'],
      ['team.boards', ''],
    ],
  )
  assert.equal(state.buckets[MAIN_PAGE_BUCKET_KEY].tabs[0].restoredTitle, 'Boards')
})

test('writes every resident session and skips churn that does not change navigation', () => {
  const writes: PersistedWorkspaceBySession[] = []
  const store = createWorkspaceStore(hydrateWorkspaceState({ 'session-a': persistedStrip(1, 0) }))
  const stop = persistWorkspaceStore(
    store,
    () => ({}),
    (bySession) => writes.push(bySession),
  )

  assert.equal(writes.length, 1)
  store.actions.selectSession('session-a')
  store.actions.updateActiveTab((tab) => ({ ...tab, pollTick: tab.pollTick + 1 }))
  assert.equal(writes.length, 1)

  store.actions.updateActiveTab((tab) => ({ ...tab, active: 'team.architecture' }))
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[1], serializeWorkspaceBuckets(store.getState().buckets))
  stop()
})

test('panes and windows each write only the docks they changed', () => {
  let disk: PersistedWorkspaceBySession = {
    'session-a': persistedStrip(1, 0),
    'session-b': persistedStrip(1, 0),
  }
  const read = () => ({ ...disk })
  const write = (bySession: PersistedWorkspaceBySession) => {
    disk = bySession
  }
  // Two panes (or windows) that each hydrated every dock.
  const left = createWorkspaceStore(hydrateWorkspaceState(disk))
  const right = createWorkspaceStore(hydrateWorkspaceState(disk))
  const stops = [
    persistWorkspaceStore(left, read, write),
    persistWorkspaceStore(right, read, write),
  ]

  left.actions.selectSession('session-a')
  left.actions.updateActiveTab((tab) => ({ ...tab, active: 'team.architecture' }))
  right.actions.selectSession('session-b')
  right.actions.updateActiveTab((tab) => ({ ...tab, active: 'team.browser' }))

  const reloaded = hydrateWorkspaceState(disk)

  assert.equal(reloaded.buckets['session-a'].tabs[0].active, 'team.architecture')
  assert.equal(reloaded.buckets['session-b'].tabs[0].active, 'team.browser')

  // A pane that closes its last tab in a dock removes that dock only.
  right.actions.closeTab(right.getState().buckets['session-b'].tabs[0].id)
  assert.equal(disk['session-b'], undefined)
  assert.ok(disk['session-a'])
  for (const stop of stops) stop()
})

test('round-trips through the per-session storage key', () => {
  const store = createWorkspaceStore(hydrateWorkspaceState({ 'session-a': persistedStrip(2, 1) }))
  const stop = persistWorkspaceStore(store)

  stop()
  assert.ok(storage.has(WORKSPACE_TABS_STORAGE_KEY))
  const reloaded = hydrateWorkspaceState()

  assert.equal(reloaded.buckets['session-a'].tabs.length, 2)
  assert.equal(reloaded.buckets['session-a'].activeTabId, reloaded.buckets['session-a'].tabs[1].id)
})

const desktopTab = (options: { filter?: string; browserUrl?: string }) =>
  createWorkspaceTabFromNavigation(
    emptyNavigation({ kind: 'team', teamId: TEAM }, 'team.desktop', options),
  )

test('only a Box desktop tab restores; a targetless or bare-display one is dropped', () => {
  // Before desktops named their Box, a Box desktop held only its expiring link.
  const tabs = [
    desktopTab({ browserUrl: 'https://box.example/stream?token=old' }),
    desktopTab({ filter: 'box-device-1' }),
    desktopTab({ filter: '3' }),
  ]
  const persisted = serializeWorkspace(tabs, tabs[0].id)

  assert.ok(persisted)
  const bucket = hydrateWorkspaceState({ 'session-a': persisted }).buckets['session-a']

  // A session's display comes back as its conversation's own tab, from the snapshot.
  assert.deepEqual(
    bucket.tabs.map((tab) => tab.filter),
    ['box-device-1'],
  )
  assert.equal(bucket.activeTabId, bucket.tabs[0].id)
})

test('a targetless desktop in a tab’s history is dropped and the current page kept', () => {
  const persisted = serializeWorkspace([desktopTab({ filter: 'box-device-1' })], null)

  assert.ok(persisted)
  const [entry] = persisted.tabs
  const target = entry.navHistory[0]

  entry.navHistory = [{ ...target, filter: '' }, target]
  entry.navHistoryIndex = 1
  const restored = hydrateWorkspaceState({ 'session-a': persisted }).buckets['session-a'].tabs[0]

  assert.equal(restored.filter, 'box-device-1')
  assert.equal(restored.navHistory.length, 1)
  assert.equal(restored.navHistoryIndex, 0)
})

test('drops a saved tab on a page of a removed provider', () => {
  const strip = persistedStrip(2, 1)
  // What an older build saved: a scope and page key this build no longer has.
  const retired = {
    scope: { kind: 'zeabur-provider', teamId: TEAM, zeaburId: 'z1' },
    active: 'zeabur.projects',
  }

  Object.assign(strip.tabs[1].navHistory[0], retired)

  const bucket = hydrateWorkspaceState({ 'session-a': strip }).buckets['session-a']

  assert.equal(bucket.tabs.length, 1)
  assert.equal(bucket.activeTabId, bucket.tabs[0].id)
  assert.equal(bucket.tabs[0].scope.kind, 'team')
})
