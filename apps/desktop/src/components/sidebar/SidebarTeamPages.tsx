import { useEffect, useRef } from 'react'

import { api } from '../../api'
import { SidebarTeamBoardsPanel } from '../../teamBoards/sidebar/SidebarTeamBoardsPanel'

import { SidebarArchiveSection } from './SidebarArchiveSection'
import { SidebarInboxPage } from './SidebarInboxPage'
import { SidebarPageList } from './SidebarPageList'
import { SidebarPageTabs } from './SidebarPageTabs'
import { SidebarSwipePages } from './SidebarSwipePages'
import { useInboxBadge } from './use-inbox-badge'
import { useSidebarModeNavigation } from './useSidebarModeNavigation'

import type { SidebarSectionList } from './sections-list'
import type { SidebarPage } from './swipe-gesture'
import type { Section } from './types'
import type { ComponentProps, UIEventHandler } from 'react'

export function SidebarTeamPages({
  page,
  onPage,
  sections,
  listProps,
  onScroll,
  onOpenPath,
}: {
  page: SidebarPage
  onPage: (page: SidebarPage) => void
  sections: Section[]
  listProps: Omit<ComponentProps<typeof SidebarSectionList>, 'sections'>
  onScroll: UIEventHandler<HTMLElement>
  /** Opens a Board from the sidebar's own list. */
  onOpenPath?: (href: string, label: string, newTab: boolean) => void
}) {
  // An open question counts on the Inbox alone, not again on the Bot or Task that asked.
  const count = sections
    .flatMap((section) => (section.title === 'Tasks' ? section.items : []))
    .filter(
      (item) => item.task && !item.bot && item.taskState === 'attention' && item.dot !== 'waiting',
    ).length
  const botCount = new Set(
    sections
      .flatMap((section) => (section.title === 'Channels' ? section.items : []))
      .filter((item) => item.channel && !item.botNested && item.unread && item.dot !== 'waiting')
      .map((item) => item.key),
  ).size
  const inboxCount = useInboxBadge(listProps.scope.teamId)
  const total = botCount + count + inboxCount

  useEffect(() => {
    api.appSetDockBadge(total).catch(() => {})
  }, [total])
  // Signing out or leaving the team view must not leave the last count on the Dock.
  useEffect(() => () => void api.appSetDockBadge(0).catch(() => {}), [])
  const changePage = useSidebarModeNavigation(onPage, sections, listProps)
  const row = useRef<HTMLDivElement>(null)
  const content = (index: 0 | 1) => (
    <SidebarPageList page={index} sections={sections} listProps={listProps} onScroll={onScroll} />
  )

  return (
    <div data-mode-pages className="flex min-h-0 flex-1 flex-col">
      <SidebarSwipePages
        page={page}
        onPage={changePage}
        pages={[
          content(0),
          content(1),
          <SidebarInboxPage
            teamId={listProps.scope.teamId}
            onOpenInbox={() => changePage(2)}
            onScroll={onScroll}
          />,
          <SidebarTeamBoardsPanel teamId={listProps.scope.teamId} onOpenPath={onOpenPath} />,
        ]}
      />
      <div ref={row} className="sidebar-mode-switcher flex items-center justify-center gap-0.5">
        <SidebarArchiveSection listProps={listProps} row={row} />
        <SidebarPageTabs
          page={page}
          onPage={changePage}
          counts={[botCount, count, inboxCount, 0]}
        />
      </div>
    </div>
  )
}
