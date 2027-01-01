import { currentMemberIds } from '@/lib/dashboards/members'
import { parseObjectId } from '@/lib/objectid'

import { visibilityOf } from './visibility'

import type { BoardAccessFields, BoardViewer } from './visibility'

/**
 * Whether a board's creator is still in the team. Only an Administrator looking
 * at another member's board needs it, since that is the one case it changes;
 * everyone else gets true without a lookup.
 */
export async function creatorInTeam(
  teamId: string,
  board: BoardAccessFields,
  viewer: BoardViewer,
  members?: Set<string>,
): Promise<boolean> {
  if (viewer.role !== 'ADMINISTRATOR') return true
  if (!board.createdBy || board.createdBy === viewer.userId) return true

  return (members ?? (await currentMemberIds(parseObjectId(teamId, 'teamId')))).has(board.createdBy)
}

/**
 * Whether a board's creator is still in the team, for every viewer at once. Only
 * a board that is not the team's and names a creator needs the lookup.
 */
export async function boardCreatorInTeam(teamId: string, board: BoardAccessFields) {
  if (visibilityOf(board) === 'team' || !board.createdBy) return true

  return (await currentMemberIds(parseObjectId(teamId, 'teamId'))).has(board.createdBy)
}
