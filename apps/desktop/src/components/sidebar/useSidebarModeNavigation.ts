import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

import {
  modeItems,
  readModeSelection,
  rememberModeSelection,
  restoreModeItem,
} from './sidebarSelection'

import type { SidebarSectionList } from './sections-list'
import type { SidebarPage } from './swipe-gesture'
import type { Section } from './types'
import type { ComponentProps, RefObject } from 'react'

type ListProps = Omit<ComponentProps<typeof SidebarSectionList>, 'sections'>

export function useSidebarModeNavigation(
  onPage: (page: SidebarPage) => void,
  sections: Section[],
  list: ListProps,
  pages: RefObject<HTMLDivElement | null>,
  openSessionId: string | null,
  // Where the open chat belongs when no row lists it.
  unlistedPage: SidebarPage | null = 1,
) {
  const teamId = list.scope.teamId
  const openKey = openSessionId ? `agent-session:${openSessionId}` : null
  const bots = modeItems(sections, 1)
  const tasks = modeItems(sections, 2)
  const selectedBot = bots.find((item) => item.active || item.key === list.active)
  const selectedTask = tasks.find((item) => item.active || item.key === list.active)

  // A notification can select a conversation without a sidebar click. Follow
  // its actual listing (including a Bot's nested Tasks) once it arrives. Using
  // the gesture handler here would reopen the last conversation on that page.
  const selected = selectedBot?.active ? selectedBot : selectedTask
  const page = selectedBot?.active ? 0 : 1
  const loading = sections.some(
    (section) => section.title === (page === 0 ? 'Channels' : 'Tasks') && section.loading,
  )
  const selectedKey = selected?.active ? selected.key : null
  const key = selectedKey && !loading ? selectedKey : null
  // A Bot's own session, or a teammate's Task never joined, has no row to follow at all.
  const unlisted =
    openKey !== null &&
    !sections.some(
      (section) => section.loading || section.items.some((i) => i.active || i.key === openKey),
    )

  // The chat that was open when the user left its page: its row arriving or finishing its load
  // must not pull them back. Its id is known before its row is.
  const left = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (openKey !== left.current) left.current = null
    if (!key || key === left.current) return
    onPage(page)
    const rows = pages.current?.querySelectorAll<HTMLElement>(
      '[data-task-reflow-key], [data-pin-slot]',
    )
    const row =
      rows &&
      [...rows].find((node) => node.dataset.taskReflowKey === key || node.dataset.pinSlot === key)

    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [key, openKey, page, onPage, pages])

  useLayoutEffect(() => {
    if (unlisted && unlistedPage !== null && openKey !== left.current) onPage(unlistedPage)
  }, [unlisted, openKey, unlistedPage, onPage])

  useEffect(() => {
    if (selectedBot) rememberModeSelection(teamId, 1, selectedBot)
  }, [teamId, selectedBot])
  useEffect(() => {
    if (selectedTask) rememberModeSelection(teamId, 2, selectedTask)
  }, [teamId, selectedTask])

  // The page and what it opens change in one event, so they render together: the main pane
  // never shows the page with nothing selected (Bots' New Bot page) in between.
  return useCallback(
    (next: SidebarPage) => {
      left.current = openKey
      onPage(next)
      if (next === 2) {
        if (list.active !== 'team.inbox') list.onSelect('team.inbox')

        return
      }
      const mode = next === 0 ? 1 : 2
      const target = restoreModeItem(next === 0 ? bots : tasks, readModeSelection(teamId, mode))

      if (!target) {
        // A list still loading is not an empty one: opening New Bot here would select a Bots row,
        // which the effect above follows back to the Bots page.
        const loadingNext = sections.some(
          (section) => section.title === (next === 0 ? 'Channels' : 'Tasks') && section.loading,
        )

        if (!loadingNext && list.active !== 'team.agent') list.onSelect('team.agent')

        return
      }
      rememberModeSelection(teamId, mode, target)
      // Never reopen the conversation already shown.
      if (target.active || list.active === target.key) return
      if (target.onActivate) target.onActivate(false)
      else list.onSelect(target.key)
    },
    [onPage, list, bots, tasks, teamId, sections, openKey],
  )
}
