import { CollapsedSidebarControls } from '../../components/sidebar/collapsed-header'
import { useSidebarHeaderControls } from '../../components/sidebar/collapsed-header-store'
import { SidebarToggleButton } from '../../components/sidebar/nav-stack'

/**
 * Windows and Linux: the strip above the sheets that the native caption buttons
 * sit in, level with the sidebar's own header. It spans every split pane, and
 * holds the sidebar's header controls while the sidebar is collapsed.
 */
export function WindowTitleStrip({ onToggleSidebar }: { onToggleSidebar: () => void }) {
  // Published only while a sidebar is mounted and collapsed.
  const collapsed = useSidebarHeaderControls() !== null

  return (
    <div className="titlebar-drag desk-titlebar-row flex flex-shrink-0 items-center pl-3.5">
      {collapsed && (
        <div className="titlebar-no-drag flex items-center">
          <SidebarToggleButton collapsed compact onClick={onToggleSidebar} />
          <CollapsedSidebarControls />
        </div>
      )}
    </div>
  )
}
