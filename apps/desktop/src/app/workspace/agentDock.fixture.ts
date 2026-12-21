// Renderer half of the browser-tabs race test. Loaded at runtime because the
// Electron main process is compiled without DOM types.
import { createWorkspaceTab } from '../workspaceTabFactory.ts'

import { exposeDockBrowserTabs } from './store/dockBrowserTabs.ts'
import { createWorkspaceStore } from './store/workspaceStore.ts'

export function agentDockFixture(session: string, teamId: string, tabId: string) {
  const store = createWorkspaceStore()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')

  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  const unexpose = exposeDockBrowserTabs({ userId: 'u1', ...store })

  store.actions.selectSession(session, { teamId })
  store.actions.openTabInSession(
    session,
    { ...createWorkspaceTab(teamId), id: tabId, active: 'team.browser' },
    { background: true },
  )

  return {
    select: (id: string) => store.actions.selectSession(id),
    show: (id: string, tab: string) => window.nuphosShowAgentTab?.(id, tab),
    state: store.getState,
    dispose() {
      unexpose()
      if (previous) Object.defineProperty(globalThis, 'window', previous)
      else Reflect.deleteProperty(globalThis, 'window')
    },
  }
}
