import { Lock, UserCheck, Users } from 'lucide-react'

import { t } from '../i18n'

import type { TeamBoardSummary, TeamBoardVisibility } from '../api/team-board-types'

// What the backend says this member may do with one board. A backend from before Boards
// had visibility says nothing: every board is the team's there, and the team role decides.

export function boardVisibility(board: TeamBoardSummary): TeamBoardVisibility {
  return board.visibility ?? 'team'
}

export function canEditBoard(board: TeamBoardSummary, teamWriter: boolean) {
  return board.access ? board.access === 'edit' : teamWriter
}

export function canDeleteBoard(board: TeamBoardSummary, teamWriter: boolean) {
  return board.canDelete ?? teamWriter
}

export const SHARING_ICON = { private: Lock, members: UserCheck, team: Users }

export function sharingLabel(visibility: TeamBoardVisibility) {
  if (visibility === 'private') return t('Private')

  return visibility === 'members' ? t('Specific members') : t('Team')
}

/** Who can see the board, as its label's tooltip says. */
export function sharingTitle(board: TeamBoardSummary, currentUserId: string) {
  const visibility = boardVisibility(board)

  if (visibility === 'team') return t('Everyone in the team can see this Board.')
  if (visibility === 'members') return t('Only the members it is shared with can see this Board.')

  // Another member's private board that this one may share: an Administrator took it
  // over because its creator is no longer in the team.
  return board.canShare && board.createdBy !== currentUserId
    ? t('Its creator is no longer in the team. Only Administrators can see it.')
    : t('Only you can see this Board.')
}
