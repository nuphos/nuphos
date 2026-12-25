import { useLayoutEffect, useSyncExternalStore } from 'react'

import type { ChatLookup, HistoryTimeline } from './historyRows'
import type { SidebarStatsButtonProps } from './SidebarStatsButton'

/** What the sidebar header offers beside its collapse toggle. */
export type SidebarHeaderControls = {
  onSearch?: () => void
  stats?: SidebarStatsButtonProps
  canGoBack: boolean
  canGoForward: boolean
  onBack?: () => void
  onForward?: () => void
  history?: HistoryTimeline
  chatOf?: ChatLookup
}

// The window has one sidebar, so one set of controls at a time.
let current: SidebarHeaderControls | null = null
const listeners = new Set<() => void>()

/** The collapsed sidebar hands its header controls to the titlebar; null takes them back. */
function publishSidebarHeaderControls(next: SidebarHeaderControls | null) {
  if (next === current) return
  current = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useSidebarHeaderControls() {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
}

/** Collapsed, the header goes with the sidebar; the titlebar shows its controls instead. */
export function usePublishSidebarHeaderControls(
  collapsed: boolean,
  controls: SidebarHeaderControls,
) {
  useLayoutEffect(() => publishSidebarHeaderControls(collapsed ? controls : null))
  useLayoutEffect(() => () => publishSidebarHeaderControls(null), [])
}
