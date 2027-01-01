import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { api, isNotFound, parseAtlasError } from '../api'
import { useAgentChanges, usePushed } from '../components/channels/agentChanges'
import { queryKeys } from '../lib/query/keys'

import { canEditBoard } from './teamBoardAccess'

// Without the team's push stream (a proxy that blocks it, an older backend), boards poll.
const POLL_MS = 15_000
const folderKey = (teamId: string) => [...queryKeys.team(teamId), 'board-folders']

export function isBoardsAccessDenied(error: unknown) {
  const { code } = parseAtlasError(error)

  return code === 'forbidden' || code === 'unauthorized'
}

export function isBoardMissing(error: unknown) {
  return isNotFound(error) || parseAtlasError(error).code === 'board_not_found'
}

export function isBoardUnavailable(error: unknown) {
  return isBoardsAccessDenied(error) || isBoardMissing(error)
}

export function refreshBoardFolders(client: ReturnType<typeof useQueryClient>, teamId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: folderKey(teamId) }),
    client.invalidateQueries({ queryKey: queryKeys.teamBoards(teamId), exact: true }),
  ])
}

export function useTeamBoardFolders(teamId: string) {
  const pushed = usePushed(teamId)

  return useQuery({
    queryKey: folderKey(teamId),
    queryFn: async () => {
      try {
        return await api.teamBoardFolders(teamId)
      } catch (error) {
        // Backends v0.167.0 to v0.171.0 serve /boards without /board-folders (#5790 arrived
        // in v0.172.0): show their Boards without folders. Remove once those are retired.
        const { code, message } = parseAtlasError(error)

        if (
          code === 'route_not_found' ||
          (code === 'not_found' && /^Route GET \S* not found$/.test(message))
        )
          return null
        throw error
      }
    },
    refetchInterval: pushed ? false : POLL_MS,
  })
}

/**
 * Keeps a team's boards fresh while one is on screen: each push naming a board reads
 * that board and the list again, and the stream coming back reads all of them.
 */
function useTeamBoardChanges(teamId: string) {
  const client = useQueryClient()
  const pushed = usePushed(teamId)

  useAgentChanges(teamId)
  useEffect(
    () =>
      api.onTeamBoardChanges((change) => {
        if (change.teamId !== teamId) return
        if (change.boardId) {
          void client.invalidateQueries({ queryKey: queryKeys.teamBoards(teamId), exact: true })
          void client.invalidateQueries({ queryKey: queryKeys.teamBoard(teamId, change.boardId) })
        } else void refreshBoardFolders(client, teamId)
      }),
    [client, teamId],
  )
  useEffect(() => {
    if (!pushed) return
    void client.invalidateQueries({ queryKey: folderKey(teamId) })
    void client.invalidateQueries({ queryKey: queryKeys.teamBoards(teamId) })
  }, [client, teamId, pushed])

  return pushed ? false : POLL_MS
}

export function useTeamBoards(teamId: string) {
  const refetchInterval = useTeamBoardChanges(teamId)

  return useQuery({
    queryKey: queryKeys.teamBoards(teamId),
    queryFn: () => api.teamBoardsList(teamId),
    retry: (attempt, error) => !isBoardsAccessDenied(error) && attempt < 3,
    refetchInterval,
  })
}

/**
 * One board's page and its items, read again whenever it changes. Its runners too for
 * someone who may run them, an Editor or Administrator who can edit this board: a run
 * starting or ending is a change to the board.
 */
export function useTeamBoard(teamId: string, boardId: string, teamWriter: boolean) {
  const refetchInterval = useTeamBoardChanges(teamId)
  const board = useQuery({
    queryKey: queryKeys.teamBoard(teamId, boardId),
    queryFn: () => api.teamBoardGet(teamId, boardId),
    retry: (attempt, error) => !isBoardUnavailable(error) && attempt < 3,
    refetchInterval,
  })
  const items = useQuery({
    queryKey: queryKeys.teamBoardItems(teamId, boardId),
    queryFn: () => api.teamBoardItems(teamId, boardId),
    refetchInterval,
  })
  const runners = useQuery({
    queryKey: queryKeys.teamBoardRunners(teamId, boardId),
    queryFn: () => api.teamBoardRunners(teamId, boardId),
    enabled: teamWriter && Boolean(board.data && canEditBoard(board.data, teamWriter)),
    // A run cut short (a backend restart) ends by its lease expiring, which pushes nothing.
    refetchInterval: ({ state }) =>
      state.data?.some((runner) => runner.running) ? POLL_MS : refetchInterval,
  })

  return { board, items, runners }
}
