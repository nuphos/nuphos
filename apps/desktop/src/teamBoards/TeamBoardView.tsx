import { ArrowLeft, Download, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { api } from '../api'
import { downloadArtifact } from '../components/agent/artifacts/artifactActions'
import { AppAlertDialog } from '../components/ui/alert-dialog'
import { Button } from '../components/ui/button'
import { IconButton } from '../components/ui/icon-button'
import { InlineRename } from '../components/ui/inline-rename'
import { toast } from '../components/ui/toast'
import { useTheme } from '../hooks/useTheme'
import { t } from '../i18n'

import { canDeleteBoard, canEditBoard } from './teamBoardAccess'
import { teamBoardExportVersion } from './teamBoardExport'
import { TeamBoardFrame } from './TeamBoardFrame'
import { TeamBoardShareMenu } from './TeamBoardShareMenu'
import { isBoardMissing, isBoardUnavailable, useTeamBoard } from './useTeamBoards'

/** One board: its page in the sandbox, under the host's own toolbar. */
export function TeamBoardView({
  teamId,
  boardId,
  currentUserId,
  teamWriter,
  onBack,
}: {
  teamId: string
  boardId: string
  currentUserId: string
  /** An Editor or Administrator, for what the board itself doesn't decide. */
  teamWriter: boolean
  onBack: () => void
}) {
  const { resolved: theme } = useTheme()
  const { board, items } = useTeamBoard(teamId, boardId)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const value = board.data

  if (!value || isBoardUnavailable(board.error)) {
    if (board.isPending) return <div className="flex-1" aria-busy />
    const gone = isBoardUnavailable(board.error)

    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[13px] text-secondary">
          {isBoardMissing(board.error)
            ? t('This Board was deleted or is no longer shared with you.')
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

  const canEdit = canEditBoard(value, teamWriter)
  const canDelete = canDeleteBoard(value, teamWriter)
  const exportBoard = async () => {
    setExporting(true)
    try {
      // Read again: what is on screen can trail the last write until the next push or poll.
      const [current, saved] = await Promise.all([
        api.teamBoardGet(teamId, boardId),
        api.teamBoardItems(teamId, boardId),
      ])

      await downloadArtifact(teamBoardExportVersion(current, saved, theme))
    } catch (error) {
      toast.apiError(t('Could not prepare the download'), error)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The workspace panel toggle sits over this row's right end. */}
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line-control pl-2 pr-[var(--dock-toggle-pad)]">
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
        <TeamBoardShareMenu
          teamId={teamId}
          board={value}
          currentUserId={currentUserId}
          teamWriter={teamWriter}
        />
        <IconButton
          label={t('Reload')}
          icon={<RefreshCw />}
          size="sm"
          onClick={() => void Promise.all([board.refetch(), items.refetch()])}
        />
        <IconButton
          label={t('Export')}
          icon={<Download />}
          size="sm"
          disabled={exporting}
          onClick={() => void exportBoard()}
        />
        {canDelete && (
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
        open={canDelete && deleting}
        destructive
        title={t('Delete this Board?')}
        description={t('"{title}" and its items are removed for everyone who can see it.', {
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
