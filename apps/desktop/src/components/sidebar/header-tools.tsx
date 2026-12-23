import { LayoutDashboard } from 'lucide-react'

import { t } from '../../i18n'
import { SidebarSearchButton } from '../session-search/SidebarSearchButton'
import { Tooltip } from '../ui/tooltip'

import { SidebarStatsButton } from './SidebarStatsButton'

import type { SidebarStatsButtonProps } from './SidebarStatsButton'

/**
 * Search, Stats and Boards: the tools beside the collapse toggle. The sidebar
 * header shows them, and so does the titlebar once the sidebar is collapsed.
 */
export function SidebarHeaderTools({
  onSearch,
  stats,
}: {
  onSearch?: () => void
  stats?: SidebarStatsButtonProps
}) {
  return (
    <>
      {onSearch && <SidebarSearchButton onSearch={onSearch} />}
      {stats && <SidebarStatsButton {...stats} />}
      {stats && (
        <Tooltip content={t('Boards')}>
          <button
            type="button"
            aria-label={t('Boards')}
            aria-pressed={stats.active === 'team.boards'}
            className="titlebar-no-drag flex size-7 items-center justify-center rounded-md text-tertiary hover:bg-[var(--sidebar-overlay-hover)] aria-pressed:bg-[var(--sidebar-overlay-active)]"
            onClick={() => stats.onSelect('team.boards')}
          >
            <LayoutDashboard className="size-[15px]" strokeWidth={1.5} />
          </button>
        </Tooltip>
      )}
    </>
  )
}
