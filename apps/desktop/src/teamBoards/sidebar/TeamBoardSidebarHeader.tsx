import clsx from 'clsx'
import { FolderPlus } from 'lucide-react'

import { SIDEBAR_GROUP_TITLE_CLASS } from '../../components/SidebarNavItem'
import { t } from '../../i18n'

import { TeamBoardNewButton } from './TeamBoardNewButton'

import type { TeamBoard } from '../../api/team-board-types'

const BUTTON =
  'flex size-7 items-center justify-center rounded-lg text-tertiary hover:bg-state-hover hover:text-main'

/**
 * The list's title and, for those who may edit, a new folder and a new board.
 * Reload lives on the right-click menu of the space around the list.
 */
export function TeamBoardSidebarHeader({
  teamId,
  canEdit,
  onNewFolder,
  onCreated,
}: {
  teamId: string
  canEdit: boolean
  onNewFolder: () => void
  onCreated: (board: TeamBoard) => void
}) {
  return (
    <div className="flex h-7 shrink-0 items-center px-2.5 pb-1">
      <h3 className={clsx(SIDEBAR_GROUP_TITLE_CLASS, 'min-w-0 flex-1')}>{t('Boards')}</h3>
      {canEdit && (
        <>
          <button
            type="button"
            title={t('New folder')}
            aria-label={t('New folder')}
            data-team-boards-new-folder
            onClick={onNewFolder}
            className={BUTTON}
          >
            <FolderPlus aria-hidden strokeWidth={1.8} className="size-4" />
          </button>
          <TeamBoardNewButton teamId={teamId} onCreated={onCreated} />
        </>
      )}
    </div>
  )
}
