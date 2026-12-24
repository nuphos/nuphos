import { AppSelect } from '../components/ui/select'
import { t } from '../i18n'

import { boardVisibility, SHARING_ICON, sharingLabel } from './teamBoardAccess'

import type { TeamBoardFolder, TeamBoardSummary } from '../api/team-board-types'

/** One board in the list. `folders` is empty for a member who may not move it. */
export function TeamBoardRow({
  board,
  folders,
  disabled,
  onOpen,
  onMove,
}: {
  board: TeamBoardSummary
  folders: TeamBoardFolder[]
  disabled: boolean
  onOpen: () => void
  onMove: (folderId: string | null) => void
}) {
  const visibility = boardVisibility(board)
  const Icon = SHARING_ICON[visibility]

  return (
    <li className="flex min-w-0 shrink-0 items-center rounded-lg hover:bg-state-hover">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left"
      >
        <span className="truncate text-[13px] text-main">{board.title}</span>
        {/* The team's boards are the usual case and carry no mark. */}
        {visibility !== 'team' && (
          <span
            role="img"
            aria-label={sharingLabel(visibility)}
            title={sharingLabel(visibility)}
            className="flex shrink-0 text-tertiary"
          >
            <Icon className="size-3.5" aria-hidden />
          </span>
        )}
      </button>
      {folders.length > 0 && (
        <AppSelect
          ariaLabel={t('Move to folder')}
          size="sm"
          disabled={disabled}
          value={
            folders.some((folder) => folder.id === board.folderId) ? (board.folderId ?? '') : ''
          }
          onValueChange={(folderId) => onMove(folderId || null)}
          className="mr-2 w-28"
          options={[
            { value: '', label: t('No folder') },
            ...folders.map((folder) => ({ value: folder.id, label: folder.name })),
          ]}
        />
      )}
    </li>
  )
}
