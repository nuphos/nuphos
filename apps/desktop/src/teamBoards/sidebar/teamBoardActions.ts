import { api } from '../../api'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { queryClient } from '../../lib/query/client'
import { queryKeys } from '../../lib/query/keys'
import { refreshBoardFolders } from '../useTeamBoards'

import { forgetLastTeamBoard, rememberTeamBoard, selectedTeamBoard } from './teamBoardView'

import type { TeamBoardSummary } from '../../api/team-board-types'

/**
 * Paint the change into the cached list at once, then tell the API; if it
 * refuses, put the list back the way it was and say so.
 */
async function optimistic(
  teamId: string,
  edit: (boards: TeamBoardSummary[]) => TeamBoardSummary[],
  request: () => Promise<unknown>,
  failure: string,
) {
  const key = queryKeys.teamBoards(teamId)
  const before = queryClient.getQueryData<TeamBoardSummary[]>(key)

  if (before) queryClient.setQueryData(key, edit(before))
  try {
    await request()
  } catch (error) {
    if (before) queryClient.setQueryData(key, before)
    toast.apiError(failure, error)

    return false
  }
  void queryClient.invalidateQueries({ queryKey: key, exact: true })

  return true
}

const patch =
  (boardId: string, change: Partial<TeamBoardSummary>) => (boards: TeamBoardSummary[]) =>
    boards.map((board) => (board.id === boardId ? { ...board, ...change } : board))

export function renameTeamBoard(teamId: string, boardId: string, title: string) {
  const trimmed = title.trim()

  if (!trimmed) return Promise.resolve(false)

  return optimistic(
    teamId,
    patch(boardId, { title: trimmed }),
    () => api.teamBoardUpdate(teamId, boardId, { title: trimmed }),
    t('Could not rename this Board'),
  )
}

/** Into a folder, or out of every folder with null. */
export function moveTeamBoardToFolder(teamId: string, boardId: string, folderId: string | null) {
  return optimistic(
    teamId,
    patch(boardId, { folderId }),
    () => api.teamBoardUpdate(teamId, boardId, { folderId }),
    t('Could not move this Board'),
  )
}

/** Removes the board for everyone on the team. */
export async function deleteTeamBoard(teamId: string, boardId: string) {
  const gone = await optimistic(
    teamId,
    (boards) => boards.filter((board) => board.id !== boardId),
    () => api.teamBoardDelete(teamId, boardId),
    t('Could not delete this Board'),
  )

  if (gone && selectedTeamBoard(teamId) === boardId) rememberTeamBoard(teamId, null)
  // And it is not where the next switch to Boards lands.
  if (gone) forgetLastTeamBoard(teamId, boardId)

  return gone
}

/** A folder change, then the folders and the boards in them read again. */
async function folderChange<T>(teamId: string, request: () => Promise<T>, failure: string) {
  try {
    const result = await request()

    await refreshBoardFolders(queryClient, teamId)

    return result
  } catch (error) {
    toast.apiError(failure, error)

    return null
  }
}

export function createTeamBoardFolder(teamId: string, name: string) {
  return folderChange(
    teamId,
    () => api.teamBoardFolderCreate(teamId, name.trim()),
    t('Could not create folder'),
  )
}

export function renameTeamBoardFolder(teamId: string, folderId: string, name: string) {
  return folderChange(
    teamId,
    () => api.teamBoardFolderRename(teamId, folderId, name.trim()),
    t('Could not rename folder.'),
  )
}

export function deleteTeamBoardFolder(teamId: string, folderId: string) {
  return folderChange(
    teamId,
    () => api.teamBoardFolderDelete(teamId, folderId).then(() => true),
    t('Could not delete folder'),
  )
}
