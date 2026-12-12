import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import {
  DEFAULT_COLLAPSED_GROUPS,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_KEY,
  loadGroupState,
  readGroupStateRaw,
  storedFoldCollapsed,
  storedSidebarWidth,
  subscribeGroupState,
  writeGroupFold,
} from './state'

import type { Section } from './types'
import type { UIEvent } from 'react'

/** Integration groups open only by hand, and only until the team changes. */
const foldedAtRest = (title: string) => DEFAULT_COLLAPSED_GROUPS.has(title)

export function useSidebarChrome({ teamId, collapsed }: { teamId: string; collapsed: boolean }) {
  const [width, setWidth] = useState(storedSidebarWidth)
  const [dragging, setDragging] = useState(false)
  // When collapsed, hovering the window's left edge slides the sidebar out as a
  // floating overlay. `peek` tracks that hover; reset whenever collapse toggles
  // so a fresh collapsed state always starts hidden.
  const [peek, setPeek] = useState(false)
  const [peekCollapsed, setPeekCollapsed] = useState(collapsed)
  // Collapsing with the pointer still over the sidebar (its own toggle) must
  // leave it hidden: the panel sliding away under the pointer would otherwise
  // count as hovering it and float straight back. Peeking stays off until the
  // pointer has left the sidebar's width once.
  const [peekLocked, setPeekLocked] = useState(false)

  if (collapsed !== peekCollapsed) {
    setPeekCollapsed(collapsed)
    setPeek(false)
    setPeekLocked(collapsed)
  }
  useEffect(() => {
    if (!peekLocked) return
    const release = (event: MouseEvent) => {
      if (event.clientX >= width) setPeekLocked(false)
    }

    // The pointer leaving the window, say through the left edge, is just as much a leave: it
    // can come back at the edge without crossing the sidebar's old width.
    const leave = () => setPeekLocked(false)

    window.addEventListener('mousemove', release)
    document.documentElement.addEventListener('mouseleave', leave)

    return () => {
      window.removeEventListener('mousemove', release)
      document.documentElement.removeEventListener('mouseleave', leave)
    }
  }, [peekLocked, width])
  const requestPeek = useCallback((next: boolean) => setPeek(next && !peekLocked), [peekLocked])
  // Read straight from storage, never from a copy: the only thing that changes
  // a fold is the user's own toggle, in this window or another.
  const groupStateRaw = useSyncExternalStore(subscribeGroupState, readGroupStateRaw, () => null)
  const groupState = useMemo(() => loadGroupState(teamId, groupStateRaw), [teamId, groupStateRaw])
  // Ephemeral expansion of the always-folded integration groups: lives only in
  // memory and resets on team switch, so those groups are folded at rest.
  const [openedAtRest, setOpenedAtRest] = useState<Set<string>>(() => new Set())
  // Reset during render — the documented "storing information from previous
  // renders" pattern (cf. SidebarNavStack).
  const [seededTeamId, setSeededTeamId] = useState(teamId)

  if (seededTeamId !== teamId) {
    setSeededTeamId(teamId)
    setOpenedAtRest(new Set())
  }
  const isGroupCollapsed = useCallback(
    (section: Pick<Section, 'title' | 'defaultCollapsed'>) => {
      // The title-less top nav is the app itself; there is nothing to fold it
      // into and no header to fold it from.
      if (!section.title) return false
      const title = section.title

      return foldedAtRest(title)
        ? !openedAtRest.has(title)
        : storedFoldCollapsed(groupState, { ...section, title })
    },
    [groupState, openedAtRest],
  )

  useEffect(() => {
    if (!dragging) return
    function move(e: MouseEvent) {
      setWidth(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, e.clientX)))
    }
    function up() {
      setDragging(false)
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)

    return () => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
    }
  }, [dragging])

  useEffect(() => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width))
  }, [width])

  const toggleGroup = useCallback(
    (section: Pick<Section, 'title' | 'defaultCollapsed'>) => {
      // Only a titled section has a header to toggle from.
      const title = section.title

      if (!title) return
      if (foldedAtRest(title)) {
        setOpenedAtRest((prev) => {
          const next = new Set(prev)

          if (next.has(title)) next.delete(title)
          else next.add(title)

          return next
        })

        return
      }
      writeGroupFold(teamId, title, isGroupCollapsed(section) ? 'open' : 'closed')
    },
    [isGroupCollapsed, teamId],
  )

  // Overlay scrollbar: the nav thumb is hidden by default (see `.scrollbar-overlay`
  // in index.css) and revealed on hover. Flag active scrolling with a
  // `data-scrolling` attribute so the thumb also shows while the wheel/trackpad
  // moves even when the pointer isn't over the sidebar, then fades out shortly
  // after scrolling stops. We mutate the DOM node directly to avoid re-rendering
  // the whole nav on every scroll event. `data-scrolled` marks a list scrolled
  // off its top, which fades in the divider under the search row.
  const navScrollHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleNavScroll = useCallback((e: UIEvent<HTMLElement>) => {
    const el = e.currentTarget

    el.toggleAttribute('data-scrolled', el.scrollTop > 0)
    el.setAttribute('data-scrolling', 'true')
    if (navScrollHideTimer.current) clearTimeout(navScrollHideTimer.current)
    navScrollHideTimer.current = setTimeout(() => {
      el.removeAttribute('data-scrolling')
    }, 900)
  }, [])

  useEffect(
    () => () => {
      if (navScrollHideTimer.current) clearTimeout(navScrollHideTimer.current)
    },
    [],
  )

  return {
    width,
    dragging,
    setDragging,
    peek,
    setPeek: requestPeek,
    isGroupCollapsed,
    toggleGroup,
    handleNavScroll,
  }
}
