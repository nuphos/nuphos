import { LayoutDashboard } from 'lucide-react'

import { t } from '../../i18n'
import { SidebarSearchButton } from '../session-search/SidebarSearchButton'
import { Tooltip } from '../ui/tooltip'

export type SidebarBoards = { active: string; onSelect: (key: string) => void }

/**
 * Search and Boards. The sidebar header shows them, and so does the titlebar
 * once the sidebar is collapsed.
 */
export function SidebarHeaderTools({
  onSearch,
  boards,
}: {
  onSearch?: () => void
  boards?: SidebarBoards
}) {
  return (
    <>
      {onSearch && <SidebarSearchButton onSearch={onSearch} />}
      {boards && (
        <Tooltip content={t('Boards')}>
          <button
            type="button"
            aria-label={t('Boards')}
            aria-pressed={boards.active === 'team.boards'}
            className="titlebar-no-drag flex size-7 items-center justify-center rounded-md text-tertiary hover:bg-[var(--sidebar-overlay-hover)] aria-pressed:bg-[var(--sidebar-overlay-active)]"
            onClick={() => boards.onSelect('team.boards')}
          >
            <LayoutDashboard className="size-[15px]" strokeWidth={1.5} />
          </button>
        </Tooltip>
      )}
    </>
  )
}
