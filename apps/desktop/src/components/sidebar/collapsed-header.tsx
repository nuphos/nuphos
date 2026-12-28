import { useSidebarHeaderControls } from './collapsed-header-store'
import { SidebarHeaderTools } from './header-tools'
import { SidebarHistoryButtons } from './history-buttons'

/**
 * Search, Stats, Boards and Back/Forward for the titlebar while the sidebar is
 * collapsed, so hiding the sidebar doesn't hide them too. Renders nothing until
 * the sidebar publishes them.
 */
export function CollapsedSidebarControls() {
  const controls = useSidebarHeaderControls()

  if (!controls) return null
  const { onSearch, stats, ...history } = controls

  return (
    <div
      data-collapsed-sidebar-controls
      className="titlebar-no-drag flex flex-shrink-0 items-center"
    >
      <SidebarHeaderTools onSearch={onSearch} stats={stats} />
      <div className="ml-0.5 [&_button]:w-6">
        <SidebarHistoryButtons {...history} />
      </div>
    </div>
  )
}
