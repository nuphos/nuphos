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
  onOpenConversation,
}: {
  teamId: string
  currentUserId: string
  boardId: string
  /** '' goes back to the list. */
  onOpenBoard: (boardId: string) => void
  onOpenConversation: (sessionId: string) => void
}) {
  const role = useTeamMemberList(teamId)?.find((member) => member.id === currentUserId)?.role
  const canEdit = role === 'ADMINISTRATOR' || role === 'EDITOR'

  if (boardId)
    return (
      <TeamBoardView
        key={boardId}
        teamId={teamId}
        boardId={boardId}
        canEdit={canEdit}
        onBack={() => onOpenBoard('')}
        onOpenConversation={onOpenConversation}
      />
    )

  return <TeamBoardsList teamId={teamId} canEdit={canEdit} onOpenBoard={onOpenBoard} />
}
