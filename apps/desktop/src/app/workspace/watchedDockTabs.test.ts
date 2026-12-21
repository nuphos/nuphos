import assert from 'node:assert/strict'
import test from 'node:test'

import { createWorkspaceTab } from '../workspaceTabFactory.ts'

import { createWorkspaceState } from './store/workspaceState.ts'
import { createWorkspaceStore } from './store/workspaceStore.ts'
import { exposeDockBrowserTabs } from './store/dockBrowserTabs.ts'
import {
  browserViewId,
  isWatchedDockTab,
  paneLayout,
  registerBrowserView,
  setWatchedDockTab,
  watchedTabsOf,
} from './watchedDockTabs.ts'

import type { WebviewTag } from 'electron'

const TEAM = 'aaaaaaaaaaaaaaaaaaaaaaaa'

test("mountTab mounts a conversation's tab without showing it", () => {
  const shown = { ...createWorkspaceTab(TEAM), id: 'shown' }
  const watched = { ...createWorkspaceTab(TEAM), id: 'watched' }
  const store = createWorkspaceStore(
    createWorkspaceState({
      chat: {
        tabs: [shown, watched],
        activeTabId: 'shown',
        mountedTabIds: new Set(),
        dockOpen: false,
      },
    }),
  )

  store.actions.mountTab('chat', 'watched')
  store.actions.mountTab('chat', 'not-a-tab')
  const bucket = store.getState().buckets.chat

  assert.deepEqual([...(bucket?.mountedTabIds ?? [])].sort(), ['shown', 'watched'])
  assert.equal(bucket?.activeTabId, 'shown')
  assert.equal(bucket?.dockOpen, false)
})

test("a watched tab's page id arrives once its view attaches, or null in time", async () => {
  const waiting = browserViewId('tab-1', 1000)
  const unregister = registerBrowserView('tab-1', {
    getWebContentsId: () => 42,
  } as unknown as WebviewTag)

  assert.equal(await waiting, 42)
  assert.equal(await browserViewId('tab-1', 10), 42)
  unregister()
  assert.equal(await browserViewId('tab-1', 10), null)
})

test('one phone per tab: a second is refused, and the first keeps its watch', async () => {
  const tab = {
    ...createWorkspaceTab(TEAM),
    id: 'b1',
    active: 'team.browser',
    browserUrl: 'https://user.test/',
  }
  const store = createWorkspaceStore(
    createWorkspaceState({
      chat: { tabs: [tab], activeTabId: 'b1', mountedTabIds: new Set(), dockOpen: false },
    }),
  )
  const globals = globalThis as unknown as { window?: Window }

  globals.window ??= {} as Window
  const unexpose = exposeDockBrowserTabs({
    userId: 'u1',
    getState: store.getState,
    dispatch: store.dispatch,
    actions: store.actions,
  })
  const first = window.nuphosWatchDockTab?.('chat', 'b1', 390, 700)
  const unregister = registerBrowserView('b1', {
    getWebContentsId: () => 7,
  } as unknown as WebviewTag)

  assert.equal(await first, 7)
  assert.equal(await window.nuphosWatchDockTab?.('chat', 'b1', 390, 700), null)
  assert.equal(isWatchedDockTab('b1'), true)
  window.nuphosUnwatchDockTab?.('b1')
  assert.equal(isWatchedDockTab('b1'), false)
  unregister()
  unexpose()
})

test("a conversation's sidebar row knows which of its tabs a phone views", () => {
  setWatchedDockTab('t1', { width: 390, height: 700, sessionId: 'chat-a' })
  setWatchedDockTab('t2', { width: 390, height: 700, sessionId: 'chat-b' })
  assert.deepEqual(watchedTabsOf('chat-a'), ['t1'])
  assert.deepEqual(watchedTabsOf('chat-c'), [])
  setWatchedDockTab('t1', null)
  setWatchedDockTab('t2', null)
  assert.deepEqual(watchedTabsOf('chat-a'), [])
})

test('a watched tab off screen stays laid out invisibly; any other pane is as before', () => {
  const watch = { width: 390, height: 700, sessionId: 'chat' }

  assert.deepEqual(paneLayout(true, true, undefined), {
    className: 'h-full min-w-0 flex flex-col relative',
  })
  assert.deepEqual(paneLayout(false, true, undefined), { className: 'hidden' })
  // On the Mac's screen, a watched tab is left alone.
  assert.equal(paneLayout(true, true, watch).style, undefined)
  // Inactive, or in a closed dock: fixed at the phone's size, transparent.
  for (const [active, dockVisible] of [
    [false, true],
    [true, false],
  ] as const)
    assert.deepEqual(paneLayout(active, dockVisible, watch).style, {
      position: 'fixed',
      left: 0,
      top: 0,
      width: 390,
      height: 700,
      opacity: 0,
      pointerEvents: 'none',
    })
})

test("an agent's tab opens unseen in its conversation's dock, painting at a desktop's size", async () => {
  const shown = { ...createWorkspaceTab(TEAM), id: 'shown' }
  const store = createWorkspaceStore(
    createWorkspaceState({
      chat: { tabs: [shown], activeTabId: 'shown', mountedTabIds: new Set(), dockOpen: false },
    }),
  )
  const globals = globalThis as unknown as { window?: Window }

  globals.window ??= {} as Window
  const unexpose = exposeDockBrowserTabs({
    userId: 'u1',
    getState: store.getState,
    dispatch: store.dispatch,
    actions: store.actions,
  })
  const opened = window.nuphosOpenAgentTab?.('chat', TEAM, 'https://example.com/a?b=1')
  const bucket = () => store.getState().buckets.chat
  const tab = bucket()?.tabs.find((candidate) => candidate.id !== 'shown')

  assert.ok(tab)
  assert.deepEqual([tab.active, tab.browserUrl], ['team.browser', 'https://example.com/a?b=1'])
  const unregister = registerBrowserView(tab.id, {
    getWebContentsId: () => 9,
  } as unknown as WebviewTag)

  assert.deepEqual(await opened, { tab: tab.id, id: 9 })
  assert.equal(bucket()?.activeTabId, 'shown')
  assert.equal(bucket()?.mountedTabIds.has(tab.id), true)
  // Laid out at a desktop's size while out of sight, and no phone's watch.
  assert.deepEqual(
    paneLayout(false, false, { width: 1440, height: 900, sessionId: 'chat', agent: true }).style
      ?.width,
    1440,
  )
  assert.equal(isWatchedDockTab(tab.id), true)
  assert.deepEqual(watchedTabsOf('chat'), [])
  setWatchedDockTab(tab.id, null)
  unregister()
  unexpose()
})

for (const path of [[], ['B'], ['B', 'C']]) {
  test(`a delayed agent show stays in A after ${['A', ...path].join(' → ')}`, async () => {
    const store = createWorkspaceStore(createWorkspaceState({}))
    const globals = globalThis as unknown as { window?: Window }

    globals.window ??= {} as Window
    const unexpose = exposeDockBrowserTabs({ userId: 'u1', ...store })

    try {
      store.actions.selectSession('A', { teamId: TEAM })
      const tab = { ...createWorkspaceTab(TEAM), active: 'team.browser' }

      store.actions.openTabInSession('A', tab, { background: true })
      const pending = Promise.resolve().then(() => window.nuphosShowAgentTab?.('A', tab.id))

      for (const id of path) store.actions.selectSession(id, { teamId: TEAM })
      const before = store.getState()

      assert.equal(await pending, path.length ? 'background' : 'visible')
      const after = store.getState()

      assert.equal(after.sessionId, path.at(-1) ?? 'A')
      assert.equal(after.buckets.A?.dockOpen, true)
      assert.equal(after.buckets.A?.activeTabId, tab.id)
      for (const id of path) assert.equal(after.buckets[id], before.buckets[id])
      assert.equal(window.nuphosShowAgentTab?.('B', tab.id), null)
    } finally {
      unexpose()
    }
  })
}
