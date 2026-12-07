import { ArrowLeft, Bot, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { api } from '../api'
import { AppAlertDialog } from '../components/ui/alert-dialog'
import { Button } from '../components/ui/button'
import { IconButton } from '../components/ui/icon-button'
import { InlineRename } from '../components/ui/inline-rename'
import { useTheme } from '../hooks/useTheme'
import { t } from '../i18n'

import { TeamBoardFrame } from './TeamBoardFrame'
import { isBoardMissing, isBoardUnavailable, useTeamBoard } from './useTeamBoards'

/** One board: its page in the sandbox, under the host's own toolbar. */
export function TeamBoardView({
  teamId,
  boardId,
  canEdit,
  onBack,
  onOpenConversation,
}: {
  teamId: string
  boardId: string
  canEdit: boolean
  onBack: () => void
  onOpenConversation: (sessionId: string) => void
}) {
  const { resolved: theme } = useTheme()
  const { board, items } = useTeamBoard(teamId, boardId)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const value = board.data

  if (!value || isBoardUnavailable(board.error)) {
    if (board.isPending) return <div className="flex-1" aria-busy />
    const gone = isBoardUnavailable(board.error)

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
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line-control px-2">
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
          className="min-w-0 flex-1 truncate text-[13px] font-medium text-main"
        />
        {value.botId && (
          <IconButton
            label={t('Open the Bot')}
            icon={<Bot />}
            size="sm"
            onClick={() => value.botId && onOpenConversation(value.botId)}
          />
        )}
        <IconButton
          label={t('Reload')}
          icon={<RefreshCw />}
          size="sm"
          onClick={() => void Promise.all([board.refetch(), items.refetch()])}
        />
        {canEdit && (
          <IconButton
            label={t('Delete Board')}
            icon={<Trash2 />}
            size="sm"
            onClick={() => setDeleting(true)}
          />
        )}
      </div>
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
          onBack()
        }}
        onClose={() => setDeleting(false)}
      />
    </div>
  )
}
