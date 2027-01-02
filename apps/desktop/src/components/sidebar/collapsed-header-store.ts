import { useLayoutEffect, useSyncExternalStore } from 'react'

import type { SidebarBoards } from './header-tools'

/** What the sidebar header offers that the titlebar takes over. */
export type SidebarHeaderControls = {
  onSearch?: () => void
  boards?: SidebarBoards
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
