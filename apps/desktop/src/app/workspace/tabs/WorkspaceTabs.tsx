import { Plus as PlusIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../../../api'
import { SidebarToggleButton } from '../../../components/Sidebar'
import { CollapsedSidebarControls } from '../../../components/sidebar/collapsed-header'
import { Kbd } from '../../../components/ui/kbd'
import { Tooltip } from '../../../components/ui/tooltip'
import { UiIcon } from '../../../components/ui/ui-icon'
import { t } from '../../../i18n'
import { logNewTabRequested, logTabActivated } from '../../../lib/tabSwitchLog'
import { isPermanentSidebarPage } from '../../navItems'

import { useClosingTab } from './useClosingTab'
import { useTabDragEvents } from './useTabDragEvents'
import { useTabDragPreview } from './useTabDragPreview'
import { useTabStripFavorites } from './useTabStripFavorites'
import { WorkspaceTabItem } from './WorkspaceTabItem'
import { WorkspaceTabsContextMenu } from './WorkspaceTabsContextMenu'

import type { TabContextMenuState, WorkspaceTabsProps } from './tabsTypes'
import type { TabDropTarget } from './useTabDragPreview'
import type { CSSProperties } from 'react'

export function WorkspaceTabs({
  userId,
  tabs,
  activeTabId,
  accounts,
  onSelect,
  onNew,
  onClose,
  onDuplicate,
  onCloseOthers,
  onReorder,
  onCopyPageUrl,
  pageWindowUrl,
  sidebarCollapsed,
  onToggleSidebarCollapse,
  leading,
  trailing,
}: WorkspaceTabsProps) {
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<TabDropTarget>(null)
  const [dragOffsetX, setDragOffsetX] = useState(0)
  const [dragSlotWidth, setDragSlotWidth] = useState(0)
  const [tabDropSettling, setTabDropSettling] = useState(false)
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null)
  const closingTabRefs = useRef<Map<string, HTMLDivElement>>(new Map())

  // Keep the close affordance on the final tab too. It deliberately calls the
  // same closeTab action as Cmd+W, whose single-tab branch replaces the tab
  // with a fresh one and closes the right-hand workspace panel.
  const showClose = tabs.length > 0
  const contextMenuWindowUrl = tabContextMenu && pageWindowUrl(tabContextMenu.tabId)

  const favoriteTeamKey = Array.from(new Set(tabs.map((tab) => tab.scope.teamId)))
    .sort((a, b) => a.localeCompare(b))
    .join('\0')
  const { isFavorited, toggleFavorite } = useTabStripFavorites(userId, favoriteTeamKey)

  // Tabs share the available strip width before the strip scrolls. Reveal the
  // active tab whenever it changes; if the active tab is the last tab, keep the
  // new-tab button visible beside it too.
  const tabRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const newTabButtonRef = useRef<HTMLButtonElement | null>(null)

  const lastTabId = tabs.at(-1)?.id

  useEffect(() => {
    if (!activeTabId) return
    const activeTabEl = tabRefs.current.get(activeTabId)
    const targetEl = activeTabId === lastTabId ? newTabButtonRef.current : activeTabEl

    targetEl?.scrollIntoView({
      behavior: 'auto',
      inline: 'nearest',
      block: 'nearest',
    })
  }, [activeTabId, lastTabId, tabs.length])
  useEffect(() => {
    if (activeTabId) logTabActivated(activeTabId)
  }, [activeTabId])

  const {
    clearTabDragState,
    dropTargetRef,
    tabDropSettlingFrameRef,
    tabPointerDragRef,
    suppressTabClickRef,
    resolveTabDropTarget,
    tabPreviewOffsets,
  } = useTabDragPreview({
    tabs,
    tabRefs,
    draggingTabId,
    dropTarget,
    dragSlotWidth,
    setDraggingTabId,
    setDropTarget,
    setDragOffsetX,
    setDragSlotWidth,
  })

  const { handleTabPointerDown, handleTabMouseDown } = useTabDragEvents({
    onSelect,
    onReorder,
    tabRefs,
    setDraggingTabId,
    setDragOffsetX,
    setDragSlotWidth,
    setDropTarget,
    setTabDropSettling,
    resolveTabDropTarget,
    dropTargetRef,
    tabPointerDragRef,
    suppressTabClickRef,
    tabDropSettlingFrameRef,
    clearTabDragState,
  })

  // Close immediately. The old two-phase path selected a fallback, rendered
  // every pane, waited for a 120 ms animation, then removed the tab and
  // rendered them all again. Heavy pages made that cosmetic delay much worse.
  // The strip alone animates instead (useClosingTab), for every close path.
  const [closingTab, clearClosingTab] = useClosingTab(tabs, activeTabId, tabRefs)

  const tabItem = (
    tab: WorkspaceTabsProps['tabs'][number],
    selected = tab.id === activeTabId,
    refs = tabRefs,
    // The closing copy is a static snapshot: it never follows a drag.
    ghost = false,
  ) => (
    <WorkspaceTabItem
      key={tab.id}
      tab={tab}
      accounts={accounts}
      selected={selected}
      showClose={showClose}
      dragging={!ghost && draggingTabId === tab.id}
      dragOffsetX={dragOffsetX}
      previewOffset={ghost ? undefined : tabPreviewOffsets.get(tab.id)}
      isFavorited={isFavorited}
      toggleFavorite={toggleFavorite}
      handleClose={onClose}
      handleTabPointerDown={handleTabPointerDown}
      handleTabMouseDown={handleTabMouseDown}
      clearTabDragState={clearTabDragState}
      onSelect={onSelect}
      tabRefs={refs}
      tabPointerDragRef={tabPointerDragRef}
      suppressTabClickRef={suppressTabClickRef}
      setTabContextMenu={setTabContextMenu}
    />
  )
  const tabItems = tabs.map((tab) => tabItem(tab))

  if (closingTab) {
    tabItems.splice(
      Math.min(closingTab.index, tabItems.length),
      0,
      <div
        key={`closing-${closingTab.tab.id}`}
        className="t-tab-closing"
        style={{ '--tab-closing-w': `${String(closingTab.width)}px` } as CSSProperties}
        inert
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) clearClosingTab()
        }}
      >
        {tabItem(closingTab.tab, closingTab.selected, closingTabRefs, true)}
      </div>,
    )
  }

  const contextMenuCanFavorite = tabContextMenu
    ? !isPermanentSidebarPage(tabContextMenu.appHref)
    : false
  const contextMenuFavorited =
    contextMenuCanFavorite && tabContextMenu
      ? isFavorited(tabContextMenu.teamId, tabContextMenu.appHref)
      : false

  return (
    // Keep the native 44px titlebar geometry while a 30px tab leaves only 7px
    // above and below. This preserves the traffic-light/caption-button alignment
    // (`trafficLightPositionFor` in electron/main/windows.ts) and where the
    // sidebar header puts its own controls. A `pt-1` here pushed the tabs —
    // and the sidebar toggle that reappears beside them once the sidebar is
    // collapsed — 2px below all three.
    <div className="pr-[var(--dock-toggle-pad)] sheet-titlebar-row bg-main flex-shrink-0 flex items-center gap-0.5 titlebar-drag">
      {sidebarCollapsed && onToggleSidebarCollapse && (
        // Mirror the sidebar's titlebar button once the sidebar is hidden. On
        // macOS the leading margin clears the traffic lights it now sits beside;
        // off macOS there are none, so it sits flush left.
        <div className="titlebar-lead-ml titlebar-no-drag mr-0.5 flex flex-shrink-0 items-center">
          <SidebarToggleButton collapsed onClick={onToggleSidebarCollapse} />
          <CollapsedSidebarControls />
        </div>
      )}
      {leading}
      <div
        className="t-tab-strip flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden pl-2 scrollbar-none"
        data-drop-settling={tabDropSettling ? 'true' : undefined}
      >
        {tabItems}
        <Tooltip
          content={
            <span className="inline-flex items-center gap-1.5">
              {t('New tab')} <Kbd combo="mod+t" />
            </span>
          }
        >
          <button
            ref={newTabButtonRef}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              logNewTabRequested('plus-button')
              onNew()
            }}
            onClick={(event) => {
              // Keyboard only — pointer presses already fired at pointerdown.
              if (event.detail !== 0) return
              logNewTabRequested('plus-button')
              onNew()
            }}
            className="titlebar-no-drag ml-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-tertiary outline-none ring-0 transition-colors hover:bg-state-hover hover:text-main focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
            aria-label={t('New tab')}
          >
            <UiIcon size={16} icon={PlusIcon} className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>
      {trailing}
      {tabContextMenu && (
        <WorkspaceTabsContextMenu
          menu={tabContextMenu}
          tabCount={tabs.length}
          canFavorite={contextMenuCanFavorite}
          favorited={contextMenuFavorited}
          onNew={onNew}
          onDuplicate={onDuplicate}
          onCopyPageUrl={onCopyPageUrl}
          onOpenInWindow={
            contextMenuWindowUrl ? () => api.openPageWindow(contextMenuWindowUrl) : undefined
          }
          toggleFavorite={toggleFavorite}
          handleClose={onClose}
          onCloseOthers={onCloseOthers}
          onDismiss={() => setTabContextMenu(null)}
        />
      )}
    </div>
  )
}
