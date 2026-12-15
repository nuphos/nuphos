import { useQueryClient } from '@tanstack/react-query'
import { Folder, LayoutDashboard, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { api, parseAtlasError } from '../api'
import { EmptyState } from '../components/EmptyState'
import { AppAlertDialog } from '../components/ui/alert-dialog'
import { Button } from '../components/ui/button'
import { IconButton } from '../components/ui/icon-button'
import { InlineRename } from '../components/ui/inline-rename'
import { AppSelect } from '../components/ui/select'
import { t } from '../i18n'

import {
  isBoardsAccessDenied,
  refreshBoardFolders,
  useTeamBoardFolders,
  useTeamBoards,
} from './useTeamBoards'

import type { TeamBoardFolder, TeamBoardSummary } from '../api/team-board-types'
import type { ReactNode, SubmitEvent } from 'react'

type ListProps = {
  teamId: string
  canEdit: boolean
  onOpenBoard: (boardId: string) => void
}

const ignoreWriteError = () => {
  // The failed write is already shown in the list.
}
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The server owns folder names and placement. Unknown folder IDs stay visible at the top level. */
export function TeamBoardsList({ teamId, canEdit, onOpenBoard }: ListProps) {
  const { data: boards, error, isPending, refetch } = useTeamBoards(teamId)
  const folderQuery = useTeamBoardFolders(teamId)
  const client = useQueryClient()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const folders = folderQuery.data ?? []
  const editFolders = canEdit && Array.isArray(folderQuery.data)

  async function write(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      await action()
      await refreshBoardFolders(client, teamId)
    } catch (failure) {
      const { code, message } = parseAtlasError(failure)

      if (code === 'folder_name_conflict') setNotice(t('A folder with this name already exists.'))
      else if (code === 'folder_not_empty')
        setNotice(t('Move the boards out before deleting this folder.'))
      else setNotice(message)
      throw failure
    } finally {
      setBusy(false)
    }
  }

  function move(boardId: string, folderId: string | null) {
    void write(() => api.teamBoardUpdate(teamId, boardId, { folderId })).catch(ignoreWriteError)
  }

  function create(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim() || busy) return
    void write(async () => {
      await api.teamBoardFolderCreate(teamId, name.trim())
      setName('')
    }).catch(ignoreWriteError)
  }

  if (isPending) return <div className="flex-1" aria-busy />
  if (error && (!boards || isBoardsAccessDenied(error)))
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[13px] text-secondary">{t('Could not load Boards.')}</p>
        <Button variant="secondary" size="sm" onClick={() => void refetch()}>
          {t('Try again')}
        </Button>
      </div>
    )

  // The compact list orders Boards and folders by name on purpose. It ignores the team-shared
  // `position` and `pinnedAt`, so other clients that reorder or pin may show another order.
  const ordered = [...boards].sort((a, b) => byName.compare(a.title, b.title))
  const folderIds = new Set(folders.map((folder) => folder.id))
  const renderRows = (rows: TeamBoardSummary[]) => (
    <ul className="flex flex-col gap-px">
      {rows.map((board) => (
        <BoardRow
          key={board.id}
          board={board}
          folders={editFolders ? folders : []}
          disabled={busy}
          onOpen={() => onOpenBoard(board.id)}
          onMove={(folderId) => move(board.id, folderId)}
        />
      ))}
    </ul>
  )

  return (
    // The workspace panel toggle sits over the top right corner.
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3 pr-[var(--dock-toggle-pad)]">
      {editFolders && (
        <form onSubmit={create} className="flex items-center gap-2">
          <input
            aria-label={t('Folder name')}
            placeholder={t('Folder name')}
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            className="min-w-0 rounded-md border border-line-control bg-transparent px-2 py-1 text-[13px] text-main focus:border-primary"
          />
          <Button type="submit" variant="secondary" size="sm" disabled={busy || !name.trim()}>
            {t('New folder')}
          </Button>
        </form>
      )}
      {folderQuery.isError && (
        <div className="flex items-center gap-2 text-[13px] text-secondary">
          {t('Could not load folders.')}
          <Button variant="secondary" size="sm" onClick={() => void folderQuery.refetch()}>
            {t('Try again')}
          </Button>
        </div>
      )}
      {notice && (
        <p role="alert" className="text-[13px] text-error">
          {notice}
        </p>
      )}
      {[...folders]
        .sort((a, b) => byName.compare(a.name, b.name))
        .map((folder) => {
          const members = ordered.filter((board) => board.folderId === folder.id)

          return (
            <BoardFolder
              key={folder.id}
              folder={folder}
              count={members.length}
              editable={editFolders && !busy}
              onRename={(value) => write(() => api.teamBoardFolderRename(teamId, folder.id, value))}
              onDelete={() => write(() => api.teamBoardFolderDelete(teamId, folder.id))}
            >
              {renderRows(members)}
            </BoardFolder>
          )
        })}
      {renderRows(ordered.filter((board) => !board.folderId || !folderIds.has(board.folderId)))}
      {!ordered.length && !folders.length && (
        <EmptyState
          icon={LayoutDashboard}
          title={t('Boards')}
          description={t('Ask in a chat for a Board for your team. It shows up here.')}
        />
      )}
    </div>
  )
}

function BoardRow({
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
  return (
    <li className="flex min-w-0 shrink-0 items-center rounded-lg hover:bg-state-hover">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left"
      >
        <span className="truncate text-[13px] text-main">{board.title}</span>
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

function BoardFolder({
  folder,
  count,
  editable,
  onRename,
  onDelete,
  children,
}: {
  folder: TeamBoardFolder
  count: number
  editable: boolean
  onRename: (name: string) => Promise<unknown>
  onDelete: () => Promise<unknown>
  children: ReactNode
}) {
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)

  return (
    <section className="rounded-lg border border-line-control">
      <div className="flex min-h-9 items-center gap-2 px-2">
        <Folder className="size-4 shrink-0 text-tertiary" aria-hidden />
        <InlineRename
          value={folder.name}
          canEdit={editable}
          editing={editable && editing}
          onEditingChange={setEditing}
          onSave={onRename}
          ariaLabel={t('Folder name')}
          maxLength={80}
          errorTitle={t('Could not rename folder.')}
          className="flex-1 text-[13px] font-medium text-main"
        />
        <span className="text-[12px] tabular-nums text-tertiary">{count}</span>
        {editable && (
          <IconButton
            label={t('Delete folder')}
            icon={<Trash2 />}
            size="sm"
            onClick={() => setDeleting(true)}
          />
        )}
      </div>
      <div className="ml-4 border-l border-line-control pl-1">{children}</div>
      <AppAlertDialog
        open={deleting}
        destructive
        title={t('Delete folder')}
        description={t('Move the boards out before deleting this folder.')}
        confirmLabel={t('Delete')}
        onConfirm={async () => {
          await onDelete()
        }}
        onClose={() => setDeleting(false)}
      />
    </section>
  )
}
