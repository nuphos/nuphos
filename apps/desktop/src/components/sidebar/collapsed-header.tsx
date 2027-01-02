import { useSidebarHeaderControls } from './collapsed-header-store'
import { SidebarHeaderTools } from './header-tools'

/**
 * Search and Boards for the titlebar while the sidebar is collapsed, so hiding
 * the sidebar doesn't hide them too. Renders nothing until the sidebar
 * publishes them.
 */
export function CollapsedSidebarControls() {
  const controls = useSidebarHeaderControls()

  if (!controls) return null

  return (
    <div
      data-collapsed-sidebar-controls
      className="titlebar-no-drag flex flex-shrink-0 items-center"
    >
      <SidebarHeaderTools {...controls} />
    </div>
  )
}
