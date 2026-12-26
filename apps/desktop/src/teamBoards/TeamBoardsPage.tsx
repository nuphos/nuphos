import { useTeamMemberList } from '../hooks/useTeamMemberList'

import { TeamBoardsList } from './TeamBoardsList'
import { TeamBoardView } from './TeamBoardView'

/**
 * The team's Boards over the official API (#5413): the list, or one board when the page's
 * filter names it (/teams/T/boards/<id>).
 */
export function TeamBoardsPage({
  teamId,
  currentUserId,
  boardId,
  onOpenBoard,
}: {
  teamId: string
  currentUserId: string
  boardId: string
  /** '' goes back to the list. */
  onOpenBoard: (boardId: string) => void
}) {
  const role = useTeamMemberList(teamId)?.find((member) => member.id === currentUserId)?.role
  // What the team role allows: folders, and boards on a backend that names no access of its own.
  const teamWriter = role === 'ADMINISTRATOR' || role === 'EDITOR'

  if (boardId)
    return (
      <TeamBoardView
        key={boardId}
        teamId={teamId}
        boardId={boardId}
        currentUserId={currentUserId}
        teamWriter={teamWriter}
        onBack={() => onOpenBoard('')}
      />
    )

  return <TeamBoardsList teamId={teamId} teamWriter={teamWriter} onOpenBoard={onOpenBoard} />
}
