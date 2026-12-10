import { ArrowLeft, Bot, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { api } from '../api'
import { AppAlertDialog } from '../components/ui/alert-dialog'
import { Button } from '../components/ui/button'
import { IconButton } from '../components/ui/icon-button'
import { InlineRename } from '../components/ui/inline-rename'
import { useStableCallback } from '../hooks/useStableCallback'
import { useTheme } from '../hooks/useTheme'
import { useToolbarSlot } from '../hooks/useToolbarControls'
import { useWorkspaceTab } from '../hooks/useWorkspaceTab'
import { t } from '../i18n'

import { forgetLastTeamBoard } from './sidebar/teamBoardView'
import { TeamBoardFrame } from './TeamBoardFrame'
import { isBoardMissing, isBoardUnavailable, useTeamBoard } from './useTeamBoards'

// The page's title reads as a chat's does in its title bar (WorkspaceAgentPane).
const TITLE = 'min-w-0 truncate text-[13px] font-medium text-secondary'

/** One board: its page in the sandbox, under the host's own toolbar, which carries its title. */
export function TeamBoardView({
  teamId,
  boardId,
  canEdit,
  onBack,
  onGone,
  onOpenConversation,
}: {
  teamId: string
  boardId: string
  canEdit: boolean
  onBack: () => void
  /** Given when the page chose this board itself: a board that is gone leaves quietly. */
  onGone?: () => void
  onOpenConversation: (sessionId: string) => void
}) {
  const { resolved: theme } = useTheme()
  const { board, items } = useTeamBoard(teamId, boardId)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const value = board.data
  const gone = isBoardUnavailable(board.error)
  const leave = useStableCallback(() => onGone?.())
  // The board's title and actions belong to the host toolbar's top row, as a chat's do; its
  // right end keeps clear of the dock toggle floating over the window's corner. See
  // boardsToolbarGuard.
  const { isActive } = useWorkspaceTab()
  const titleSlot = useToolbarSlot('left', isActive)
  const actionsSlot = useToolbarSlot('right', isActive)

  useEffect(() => {
    if (gone) leave()
  }, [gone, leave])

  if (!value || gone) {
    // Still being read, or leaving for the list without a word.
    if (board.isPending || (gone && onGone)) return <div className="flex-1" aria-busy />

    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[13px] text-secondary">
          {isBoardMissing(board.error)
            ? t('This Board was deleted.')
            : t('Could not load this Board.')}
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={onBack}>
            {t('All Boards')}
          </Button>
          {!gone && (
            <Button size="sm" onClick={() => void board.refetch()}>
              {t('Try again')}
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {titleSlot &&
        createPortal(
          <>
            <IconButton label={t('All Boards')} icon={<ArrowLeft />} size="sm" onClick={onBack} />
            <InlineRename
              value={value.title}
              canEdit={canEdit}
              editing={canEdit && renaming}
              onEditingChange={setRenaming}
              onSave={(title) => api.teamBoardUpdate(teamId, boardId, { title })}
              errorTitle={t('Could not rename this Board')}
              ariaLabel={t('Board name')}
              maxLength={200}
              className={TITLE}
            />
          </>,
          titleSlot,
        )}
      {actionsSlot &&
        createPortal(
          <>
            {value.botId && (
              <IconButton
                label={t('Open the Bot')}
                icon={<Bot />}
                onClick={() => value.botId && onOpenConversation(value.botId)}
              />
            )}
            <IconButton
              label={t('Reload')}
              icon={<RefreshCw />}
              onClick={() => void Promise.all([board.refetch(), items.refetch()])}
            />
            {canEdit && (
              <IconButton
                label={t('Delete Board')}
                icon={<Trash2 />}
                onClick={() => setDeleting(true)}
              />
            )}
          </>,
          actionsSlot,
        )}
      <TeamBoardFrame
        teamId={teamId}
        boardId={boardId}
        title={value.title}
        html={value.html}
        items={items.data}
        theme={theme}
      />
      <AppAlertDialog
        open={canEdit && deleting}
        destructive
        title={t('Delete this Board?')}
        description={t('"{title}" and its items are removed for everyone in the team.', {
          title: value.title,
        })}
        confirmLabel={t('Delete')}
        onConfirm={async () => {
          await api.teamBoardDelete(teamId, boardId)
          // Not where the next switch to Boards lands, either.
          forgetLastTeamBoard(teamId, boardId)
          onBack()
        }}
        onClose={() => setDeleting(false)}
      />
    </div>
  )
}
